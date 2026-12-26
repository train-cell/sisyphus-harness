"""The wall around the code of a candidate, and the tools that it may use there.

It is the wall of the graders (`harness_eval.graders.sandbox`): no network, no file of the person,
and writing only in the folder of the check. A check of the core starts more than one program, and
they talk with each other. So a program may end one of its own, and it may use a socket file in the
folder of the check. What is still closed is the loopback network, because services of the person
listen there, and a second sandbox inside of this one. A test that needs one of them cannot be
judged here.
"""

from __future__ import annotations

import os
import re
import secrets
import shutil
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.bounded import run_bounded
from harness_eval.arena.leftovers import programs_in
from harness_eval.arena.processes import Table, process_table, stop
from harness_eval.core.errors import CoreError
from harness_eval.core.objects import WHERE
from harness_eval.graders.processes import clean_env
from harness_eval.graders.sandbox import CAT, SANDBOX_EXEC, linux_box, mac_profile

PROBE_S: Final = 60.0
GRACE_S: Final = 5.0
MOST_OUTPUT: Final = 32 << 20
# So long one test waits for something. What cannot work here at all should not hold up the rest.
TEST_LIMIT_S: Final = 60
# A program that is being ended may start another one.
MOST_LOOKS: Final = 5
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
    """`folder` is the only place in which a program behind it can write."""

    folder: Path
    before: tuple[str, ...]
    tools: Tools
    test_limit_s: int = TEST_LIMIT_S

    def run(self, words: Sequence[str], where: Path, limit_s: float, **more: str) -> Said:
        """Starts one program behind the wall. Nothing that it has started is left afterwards."""
        if limit_s <= 0:
            raise CoreError("ERR_TIME", "the check has no time left")
        mark = f"core-{secrets.token_hex(16)}"
        path = [self.tools.python.parent, self.tools.node.parent, *map(Path, WHERE.split(":"))]
        env = clean_env(self.folder) | {
            "PATH": os.pathsep.join(dict.fromkeys(map(str, path))),
            "HARNESS_KERNEL_BIN": str(where / BUILT / "debug/harness-kernel"),
            "CARGO_TARGET_DIR": str(where / BUILT),
            "CARGO_HOME": str(self.tools.cargo),
            # The environment for Python stands already, and nothing may be fetched for it.
            "UV_NO_SYNC": "1",
            "UV_PYTHON_DOWNLOADS": "never",
            "UV_CACHE_DIR": str(self.folder / "uv"),
            # What a tool remembers is no part of the code.
            "MYPY_CACHE_DIR": str(self.folder / "mypy"),
            "RUFF_CACHE_DIR": str(self.folder / "ruff"),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": str(where / "python"),
            "NO_COLOR": "1",
            "HARNESS_CORE_CHECK": mark,
            "HARNESS_TEST_LIMIT_MS": str(self.test_limit_s * 1000),
            **more,
        }
        known = process_table()
        try:
            done = run_bounded(
                [*self.before, *words],
                cwd=where,
                env=env,
                deadline_s=limit_s,
                grace_s=GRACE_S,
                output_limit=MOST_OUTPUT,
                copy_dir=None,
                stdin_text=None,
                mark=mark,
            )
        finally:
            left = self._end_programs(known)
        if left:
            raise CoreError("ERR_LEFT", f"{left} programs of a test could not be ended")
        problem = (
            f"it took longer than {limit_s:.0f} s"
            if done.timed_out
            else f"it wrote more than {MOST_OUTPUT >> 20} MiB"
            if done.output_exceeded
            else "the disk is full"
            if done.disk_low
            else ""
        )
        text = (done.stdout + done.stderr).decode("utf-8", "replace")
        return Said(done.exit_code, text, problem)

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


def _mac(folder: Path, hidden: Sequence[Path], tools: Tools) -> tuple[str, ...]:
    place = str(folder).replace("\\", "\\\\").replace('"', '\\"')
    more = (
        "(allow signal (target same-sandbox))"
        "(allow process-info* (target same-sandbox))"
        # The name and the home of the user, which stand in the paths anyway. Python asks for them.
        '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))'
        f'(allow network* (local unix-socket (subpath "{place}")))'
        f'(allow network* (remote unix-socket (subpath "{place}")))'
        # The windows of the person are terminals too, and what is typed there can be read.
        '(deny file-read* (regex #"^/dev/tty."))'
        # Python would leave its own form of a file beside the code. A program that is started with
        # an environment of its own does not know that it should not, and a test could put another
        # form there for the ones after it. Without the right to do it Python goes on in silence.
        f'(deny file-write* (regex #"^{_exactly(folder)}/tree/(.*/)?__pycache__(/|$)"))'
    )
    profile = mac_profile(folder, hidden, tools.readable(), alone=False) + more
    return (str(SANDBOX_EXEC), "-p", profile)


def build(folder: Path, tools: Tools, hidden: Sequence[Path]) -> Wall:
    """The wall that stands here and now. Without one nothing of a candidate is started. `hidden`
    names at least one place: a rule without a place would be one about everything."""
    folder = folder.resolve()
    if sys.platform == "darwin" and SANDBOX_EXEC.is_file():
        before = _mac(folder, hidden, tools)
    elif bwrap := shutil.which("bwrap"):
        before = linux_box(bwrap, folder, tools.readable())
    else:
        raise CoreError("ERR_WALL", "this computer has no sandbox for the code of a candidate")
    wall = Wall(folder, before, tools)
    _prove(wall, tools.checkout / "policy/ring0.toml")
    return wall


def _prove(wall: Wall, secret: Path) -> None:
    """A program behind it reads its own folder, and it reads nothing of the installation."""
    if not secret.is_file():
        raise CoreError("ERR_WALL", "this is no installation, so nobody can try the wall")
    word = secrets.token_hex(8)
    own = wall.folder / "probe"
    own.write_text(word, encoding="utf-8")
    try:
        seen = subprocess.run(
            [*wall.before, CAT, str(own), str(secret)],
            cwd=wall.folder,
            env={},
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=PROBE_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as problem:
        raise CoreError("ERR_WALL", f"the wall does not start: {type(problem).__name__}") from None
    if seen.returncode == 0 or seen.stdout != word.encode():
        raise CoreError("ERR_WALL", "the wall does not hold here")
