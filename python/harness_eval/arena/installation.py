"""The Python that runs and judges: the interpreter and every file that it can load code from.

It may lie where the user can write, for example below /opt/homebrew, and then an arm can write
there too. Nothing here changes a file.
"""

from __future__ import annotations

import os
import subprocess
import sys
import sysconfig
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

from harness_eval.arena.errors import ArenaError
from harness_eval.graders.processes import START

START_LIMIT_S = 60
# Compiled files are left out, because Python writes them itself. A `.DS_Store` comes from macOS.
IGNORED = frozenset({"__pycache__", ".DS_Store"})
# Tests of the standard library: many files, and no program loads them.
TESTS = frozenset({"test", "tests", "idle_test"})
# In an environment the packages of the Python below it are not loaded.
PACKAGES = frozenset({"site-packages", "dist-packages"})


@dataclass(frozen=True)
class Installation:
    """`executable` is the path that starts Python; it may be a link. The files in `single` count
    also while they do not exist, because Python looks for them."""

    executable: Path
    environment: tuple[Path, ...]
    standard: tuple[Path, ...]
    single: tuple[Path, ...]

    def files(self) -> Iterator[Path]:
        yield self.executable
        yield from self.single
        for folder in self.environment:
            yield from _below(folder, IGNORED)
        for folder in self.standard:
            yield from _below(folder, IGNORED | TESTS | PACKAGES)


def _below(root: Path, left_out: frozenset[str]) -> Iterator[Path]:
    for folder, names, files in os.walk(root):
        names[:] = sorted(set(names) - left_out)
        for name in sorted(set(files) - left_out):
            yield Path(folder, name)


def own_installation() -> Installation:
    """The Python that runs this program and that the grader is started with."""
    base = Path(sys.base_prefix)
    executable = Path(sys.executable)
    below_us = {"platbase": sys.base_exec_prefix}
    standard = [
        sysconfig.get_path("stdlib"),
        sysconfig.get_path("platstdlib", vars=below_us),
    ]
    environment = [sysconfig.get_path(name) for name in ("platstdlib", "purelib", "platlib")]
    shared = Path(str(sysconfig.get_config_var("INSTSONAME") or "libpython")).name
    return Installation(
        executable=executable,
        environment=_outermost(environment),
        standard=_outermost(standard),
        single=(
            # Which Python lies below the environment.
            executable.parent / "pyvenv.cfg",
            executable.parent.parent / "pyvenv.cfg",
            # The program of a framework on macOS, and the shared library with the interpreter.
            base / "Resources" / "Python.app" / "Contents" / "MacOS" / "Python",
            base / shared,
            base / "lib" / shared,
            # It stands before the standard library in the search path, and mostly does not exist.
            *(Path(entry) for entry in sys.path if entry.endswith(".zip")),
            *_compiled_for_the_start_program(),
        ),
    )


def _compiled_for_the_start_program() -> tuple[Path, ...]:
    """The compiled files that count all the same. The grader starts each judged program through a
    few lines of Python. They run outside of the wall, read these files, and what they print counts
    as a report of the judged code. Once a file is there, Python does not write it again."""
    imports = START.partition("\n")[0]
    show = "for module in list(sys.modules.values()):\n    print(getattr(module, '__cached__', ''))"
    done = subprocess.run(
        [os.path.realpath(sys.executable), "-I", "-S", "-c", f"{imports}\n{show}"],
        capture_output=True,
        text=True,
        timeout=START_LIMIT_S,
        check=False,
    )
    if done.returncode != 0:
        raise ArenaError("ERR_TOOL_MISSING", "the Python of the grader does not start here")
    return tuple(Path(line) for line in done.stdout.split("\n") if line.endswith(".pyc"))


def _outermost(names: list[str]) -> tuple[Path, ...]:
    """The real folders, each once, without those that lie in another one of them."""
    folders = sorted({Path(name).resolve() for name in names})
    return tuple(
        folder for folder in folders if not any(other in folder.parents for other in folders)
    )
