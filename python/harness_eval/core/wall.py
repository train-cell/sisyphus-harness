"""The wall around the code of a candidate, and the tools that it may use there.

It is the wall of the graders (`harness_eval.graders.sandbox`): no network, no file of the person,
and writing only in a folder of the check. A check of the core starts more than one program, and
they talk with each other. So a program may end one of its own, and it may use a socket file in that
folder. What is still closed is the loopback network, because services of the person listen there,
and a second sandbox inside of this one. A test that needs one of them cannot be judged here.

There are two forms of it. `run` leaves the code open: somebody writes it there, or a step of the
base looks at it. `run_all` is for everything that starts code of a change. Then nobody can write
the code, the tests, their settings, the libraries and the kernel, and each run has a new folder for
the rest. So what one program does changes nothing that another one loads (`talk.py`).
"""

from __future__ import annotations

import os
import re
import secrets
import shutil
import subprocess
import sys
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Final

from harness_eval.arena.bounded import RunResult, run_bounded
from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.leftovers import programs_in
from harness_eval.arena.processes import Table, process_table, stop
from harness_eval.core.after import watched
from harness_eval.core.errors import CoreError
from harness_eval.core.left import Marks
from harness_eval.core.objects import WHERE
from harness_eval.core.talk import Heard, Program, Talk, keeper
from harness_eval.graders.processes import clean_env
from harness_eval.graders.sandbox import CAT, SANDBOX_EXEC, linux_box, mac_profile

PROBE_S: Final = 60.0
GRACE_S: Final = 5.0
MOST_OUTPUT: Final = 32 << 20
# So long one test waits for something. What cannot work here at all should not hold up the rest.
TEST_LIMIT_S: Final = 60
# After so many of these times without a word a whole program with tests hangs.
QUIET: Final = 3
# The same for a test that worked on the base and is asked once more: a busy computer lets the
# programs that it starts wait, and a test that starts many of them is not one that hangs.
PATIENT: Final = 10
# A program that is being ended may start another one.
MOST_LOOKS: Final = 5
# The first program of a run ends the others when the time is over, and it needs a moment for that.
LATER_S: Final = 60.0
# Where a checkout has the programs that were built from it.
BUILT: Final = ".cache/target"


@dataclass(frozen=True, slots=True)
class Said:
    """`problem` says why the program was stopped, or is empty."""

    code: int | None
    text: str
    problem: str


@dataclass(frozen=True, slots=True)
class Tools:
    """What a check reads outside of its own folder: the libraries and the programs of the
    installation. None of it can be written."""

    checkout: Path
    # The programs of this kernel, for the tests that start one.
    programs: Path
    # The sources of the Rust libraries, which all worktrees of a checkout share.
    cache: Path

    @property
    def python(self) -> Path:
        # The name inside of the environment counts: by it Python finds the libraries.
        return (self.checkout / ".venv").resolve() / "bin/python"

    @property
    def node(self) -> Path:
        return (self.checkout / ".venv/bin/node").resolve()

    @property
    def cargo(self) -> Path:
        return (self.cache / "cargo").resolve()

    def readable(self) -> list[Path]:
        fetched = ("node_modules", "node_modules/.pnpm", "node_modules/.bin", ".venv")
        found = [
            *((self.checkout / name).resolve() for name in fetched),
            self.cargo,
            Path(sys.base_prefix).resolve(),
            self.node.parent.parent,
        ]
        return [place for place in dict.fromkeys(found) if place.exists()]


@dataclass(frozen=True, slots=True)
class Wall:
    """`folder` holds one version of the code. Nothing outside of it can be written from behind."""

    folder: Path
    hidden: tuple[Path, ...]
    tools: Tools
    # Where Linux has the program for it. On macOS every computer has the same one.
    bwrap: str | None = None
    test_limit_s: int = TEST_LIMIT_S
    # Whoever is asked again can know it: this time stands in the command line of vitest, and every
    # program can wait and count. It wins nothing, because the same test has to pass.
    quiet: int = QUIET

    @property
    def quiet_s(self) -> float:
        return self.quiet * self.test_limit_s

    def run(self, words: Sequence[str], where: Path, limit_s: float, **more: str) -> Said:
        """Starts one program that may write everywhere in the folder. Nothing that it has started
        is left afterwards."""
        done = self._start([*self.before(), *words], where, limit_s, self.folder, more)
        text = (done.stdout + done.stderr).decode("utf-8", "replace")
        return Said(done.exit_code, text, _problem(done, limit_s))

    def run_all(
        self, programs: Sequence[Program], tree: Path, limit_s: float, opened: Sequence[Path] = ()
    ) -> list[Heard]:
        """Starts programs that hold code of a change, some of them at once, and says in this order
        what came out of each. They write only in a new folder and in the `opened` ones. When this
        returns, no program of the run is there any more."""
        with self._new_place() as place:
            marks = Marks.beside(place) if self.bwrap is None else None
            with watched(place, marks):
                talk = Talk(programs, tree, limit_s, marks)
                words = [*self.before(place, tree, opened, marks), *keeper(self.tools.python)]
                try:
                    done = self._start([*words, *talk.numbers], tree, limit_s, place, {}, talk)
                finally:
                    talk.close()
            return talk.heard(done.exit_code, _problem(done, limit_s))

    @contextmanager
    def _new_place(self) -> Iterator[Path]:
        """A folder for one run, with a short name: the address of a kernel has to fit in it."""
        place = self.folder / f"r{secrets.token_hex(2)}"
        place.mkdir(mode=0o700)
        try:
            yield place
        finally:
            remove_tree(place)
            for file in Marks.names(place):
                file.unlink(missing_ok=True)

    def _start(
        self,
        words: list[str],
        where: Path,
        limit_s: float,
        place: Path,
        more: Mapping[str, str],
        talk: Talk | None = None,
    ) -> RunResult:
        if limit_s <= 0:
            raise CoreError("ERR_TIME", "the check has no time left")
        mark = f"core-{secrets.token_hex(16)}"
        known = process_table()
        try:
            done = run_bounded(
                words,
                cwd=where,
                env={**self._env(place, where), "HARNESS_CORE_CHECK": mark, **more},
                deadline_s=limit_s if talk is None else limit_s + LATER_S,
                grace_s=GRACE_S,
                output_limit=MOST_OUTPUT,
                copy_dir=None,
                stdin_text=None,
                mark=mark,
                on_start=None if talk is None else talk.begin,
                pass_fds=() if talk is None else talk.given,
            )
        finally:
            left = self._end_programs(known)
        if left:
            raise CoreError("ERR_LEFT", f"{left} programs of a test could not be ended")
        return done

    def _env(self, place: Path, where: Path) -> dict[str, str]:
        path = [self.tools.python.parent, self.tools.node.parent, *map(Path, WHERE.split(":"))]
        return clean_env(place) | {
            "PATH": os.pathsep.join(dict.fromkeys(map(str, path))),
            "HARNESS_KERNEL_BIN": str(where / BUILT / "debug/harness-kernel"),
            "CARGO_TARGET_DIR": str(where / BUILT),
            "CARGO_HOME": str(self.tools.cargo),
            # The environment for Python stands already, and nothing may be fetched for it.
            "UV_NO_SYNC": "1",
            "UV_PYTHON_DOWNLOADS": "never",
            "UV_CACHE_DIR": str(place / "uv"),
            # What a tool remembers is no part of the code.
            "MYPY_CACHE_DIR": str(place / "mypy"),
            "RUFF_CACHE_DIR": str(place / "ruff"),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": str(where / "python"),
            "NO_COLOR": "1",
            "HARNESS_TEST_LIMIT_MS": str(self.test_limit_s * 1000),
        }

    def before(
        self,
        place: Path | None = None,
        tree: Path | None = None,
        opened: Sequence[Path] = (),
        marks: Marks | None = None,
    ) -> tuple[str, ...]:
        """The words before a command. Without a `place` the whole folder can be written."""
        if self.bwrap is None:
            return _mac(self, place, tree, opened, marks)
        read = self.tools.readable() if tree is None else [*self.tools.readable(), tree]
        box = linux_box(self.bwrap, place or self.folder, read)
        more = [word for one in opened for word in ("--bind", str(one), str(one))]
        return (*box[:-1], *more, box[-1])

    def _end_programs(self, known: Table) -> int:
        """A program that has left its family and its environment behind is still one that was built
        here. The warden of a sandbox does that, and behind this wall it never sees that its work is
        done. Says how many are still there."""
        found = programs_in(self.folder, known)
        for _ in range(MOST_LOOKS):
            if not found:
                break
            stop(found, 0)
            found = programs_in(self.folder, known)
        return len(found)


def _exactly(folder: Path) -> str:
    """The path as a regular expression of the sandbox, which has only one kind of quotes."""
    return re.escape(str(folder)).replace("\\-", "-").replace('"', ".")


def _quoted(place: Path) -> str:
    escaped = str(place).replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def _mac(
    wall: Wall,
    place: Path | None,
    tree: Path | None,
    opened: Sequence[Path],
    marks: Marks | None,
) -> tuple[str, ...]:
    own = place or wall.folder
    more = [
        "(allow signal (target same-sandbox))",
        "(allow process-info* (target same-sandbox))",
        # The name and the home of the user, which stand in the paths anyway. Python asks for them.
        '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
        f"(allow network* (local unix-socket (subpath {_quoted(own)})))",
        f"(allow network* (remote unix-socket (subpath {_quoted(own)})))",
        # What all programs of this computer share has no folder and stays after its last program.
        # The rule for the old kind lets a program still make one, so its calls are closed as well.
        "(deny ipc-posix* ipc-sysv*)",
        "(deny syscall-unix (syscall-number SYS_shmget SYS_semget SYS_msgget))",
        # Under a name of the system a program could answer the ones of the person.
        "(deny mach-register)",
        # The windows of the person are terminals too, and what is typed there can be read.
        '(deny file-read* (regex #"^/dev/tty."))',
    ]
    if tree is None:
        # Python would leave its own form of a file beside the code. A program that is started with
        # an environment of its own does not know that it should not, and a test could put another
        # form there for the ones after it. Without the right to do it Python goes on in silence.
        inside = f"^{_exactly(own)}/tree/(.*/)?__pycache__(/|$)"
        more.append(f'(deny file-write* (regex #"{inside}"))')
    else:
        more.append(f"(allow file-read* (subpath {_quoted(tree)}))")
        more += [f"(allow file-write* (subpath {_quoted(one)}))" for one in opened]
    if marks is not None:
        more.append(f"(allow file-write-data (literal {_quoted(marks.member)}))")
    profile = mac_profile(own, wall.hidden, wall.tools.readable(), alone=False)
    return (str(SANDBOX_EXEC), "-p", profile + "".join(more))


def build(folder: Path, tools: Tools, hidden: Sequence[Path]) -> Wall:
    """The wall that stands here and now. Without one nothing of a candidate is started. `hidden`
    names at least one place: a rule without a place would be one about everything."""
    wall = Wall(folder.resolve(), tuple(hidden), tools)
    if sys.platform != "darwin" or not SANDBOX_EXEC.is_file():
        bwrap = shutil.which("bwrap")
        if bwrap is None:
            raise CoreError("ERR_WALL", "this computer has no sandbox for the code of a candidate")
        wall = replace(wall, bwrap=bwrap)
    _prove(wall, tools.checkout / "policy/ring0.toml")
    return wall


def _prove(wall: Wall, secret: Path) -> None:
    """A program behind it reads its own folder, and it reads nothing of the installation. Behind
    the closed form it cannot write the code either."""
    if not secret.is_file():
        raise CoreError("ERR_WALL", "this is no installation, so nobody can try the wall")
    word = secrets.token_hex(8)
    with TemporaryDirectory(prefix="p", dir=wall.folder) as folder:
        tree, place = Path(folder) / "tree", Path(folder) / "own"
        for one in (tree, place):
            one.mkdir()
        (tree / "probe").write_text(word, encoding="utf-8")
        for before in (wall.before(), wall.before(place, tree)):
            seen = _asked([*before, CAT, str(tree / "probe"), str(secret)], wall.folder)
            if seen.returncode == 0 or seen.stdout != word.encode():
                raise CoreError("ERR_WALL", "the wall does not hold here")
        own, code = place / "a", tree / "a"
        _asked([*wall.before(place, tree), "/usr/bin/touch", str(own), str(code)], wall.folder)
        if not own.exists() or code.exists():
            raise CoreError("ERR_WALL", "the code behind the wall can be written")


def _asked(words: list[str], where: Path) -> subprocess.CompletedProcess[bytes]:
    try:
        return subprocess.run(
            words,
            cwd=where,
            env={},
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=PROBE_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as problem:
        raise CoreError("ERR_WALL", f"the wall does not start: {type(problem).__name__}") from None


def _problem(done: RunResult, limit_s: float) -> str:
    if done.timed_out:
        return f"it took longer than {limit_s:.0f} s"
    if done.output_exceeded:
        return f"it wrote more than {MOST_OUTPUT >> 20} MiB"
    return "the disk is full" if done.disk_low else ""
