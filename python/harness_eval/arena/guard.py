"""Watches over the judge: the tasks with their answers, the code that runs and grades, and the
Python environment that both run in.

An arm runs as the same user as the runner, so it can change all three. A change stops the run and
marks it invalid, because every later attempt would be judged by something else.
"""

from __future__ import annotations

import hashlib
import os
import sys
from collections.abc import Iterator
from pathlib import Path

import harness_protocol

import harness_eval
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.task import Suite, suite_digest

CODE = tuple(Path(str(package.__file__)).parent for package in (harness_eval, harness_protocol))
# Compiled files are left out: Python writes them itself, and the grader does not read them.
COMPILED = "__pycache__"


def code_digest() -> str:
    """One digest over the Python files of the runner, the graders and the contract types."""
    digest = hashlib.sha256()
    for root in CODE:
        for path in sorted(root.rglob("*.py")):
            _add(digest, f"{root.name}/{path.relative_to(root).as_posix()}", path)
    return digest.hexdigest()


def _add(digest: hashlib._Hash, name: str, path: Path) -> None:
    content = path.read_bytes()
    digest.update(f"{name}\0{len(content)}\0".encode("utf-8", "surrogateescape"))
    digest.update(content)


def _library_files() -> Iterator[Path]:
    """The files of the environment that this Python runs in: installed packages and start files."""
    for folder, names, files in os.walk(Path(sys.prefix) / "lib"):
        names[:] = sorted(name for name in names if name != COMPILED)
        for name in sorted(files):
            yield Path(folder) / name


class Guard:
    """Remembers the judge as it is now, and tells later whether it is still the same."""

    def __init__(self, suite: Suite, code_sha256: str) -> None:
        self.suite = suite
        self.code_sha256 = code_sha256
        self._stamps = self._library_stamps()
        self._libraries = self._library_digest()

    def problem(self) -> str | None:
        """Why the judge is not the one that the run began with, or None."""
        try:
            digest = suite_digest(self.suite.root)
        except (ArenaError, OSError) as error:
            return f"ERR_SUITE_CHANGED: {error}"
        if digest != self.suite.digest:
            return "ERR_SUITE_CHANGED: the tasks are not the ones that this run began with"
        try:
            if code_digest() != self.code_sha256:
                return "ERR_JUDGE_CHANGED: the code of the runner or of the graders was changed"
            stamps = self._library_stamps()
            if stamps != self._stamps:
                # Another program may have touched a file without changing it.
                if self._library_digest() != self._libraries:
                    return "ERR_JUDGE_CHANGED: the Python environment of the runner was changed"
                self._stamps = stamps
        except OSError as error:
            return f"ERR_JUDGE_CHANGED: {error}"
        return None

    @staticmethod
    def _library_stamps() -> list[tuple[str, int, int]]:
        found = ((path, path.lstat()) for path in _library_files())
        return [(str(path), info.st_size, info.st_ctime_ns) for path, info in found]

    @staticmethod
    def _library_digest() -> str:
        digest = hashlib.sha256()
        for path in _library_files():
            _add(digest, str(path), path)
        return digest.hexdigest()
