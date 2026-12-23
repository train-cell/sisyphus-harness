"""Watches over the judge: the tasks with their answers, the code that runs and grades, and the
Python that both run in, with its libraries.

An arm runs as the same user as the runner, so it can change all of them. A change stops the run
and marks it invalid, because every later attempt would be judged by something else.
"""

from __future__ import annotations

import hashlib
import os
import stat
from collections.abc import Iterator
from dataclasses import dataclass
from importlib.machinery import all_suffixes
from pathlib import Path

import harness_protocol

import harness_eval
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.installation import IGNORED, own_installation
from harness_eval.arena.task import Suite, suite_digest

CODE = tuple(Path(str(package.__file__)).parent for package in (harness_eval, harness_protocol))
MISSING, NO_FILE = -1, -2


def code_files() -> Iterator[Path]:
    """What Python can load from our packages. A native module wins over a source file of the same
    name, so it counts too."""
    endings = tuple(all_suffixes())
    for root in CODE:
        for path in sorted(root.rglob("*")):
            if path.name.endswith(endings) and not IGNORED & set(path.relative_to(root).parts):
                yield path


def code_digest() -> str:
    """One digest over the code of the runner, the graders and the contract types."""
    digest = hashlib.sha256()
    for path in code_files():
        root = next(root for root in CODE if root in path.parents)
        _add(digest, f"{root.name}/{path.relative_to(root).as_posix()}", path)
    return digest.hexdigest()


@dataclass(frozen=True)
class _Stamp:
    """`size` is below zero when no file is there. The time of the last change is the one that a
    program cannot set, unlike the time of the last write."""

    path: str
    size: int
    number: int
    changed_ns: int


def _stamp(path: Path) -> _Stamp:
    """Links are followed, because Python follows them."""
    try:
        info = path.stat()
    except FileNotFoundError:
        return _Stamp(str(path), MISSING, 0, 0)
    size = info.st_size if stat.S_ISREG(info.st_mode) else NO_FILE
    return _Stamp(str(path), size, info.st_ino, info.st_ctime_ns)


def _add(digest: hashlib._Hash, name: str, path: Path) -> None:
    """Something that is no file is only named: to read a pipe would never end."""
    size = _stamp(path).size
    content = path.read_bytes() if size >= 0 else b""
    length = size if size < 0 else len(content)
    digest.update(f"{name}\0{length}\0".encode("utf-8", "surrogateescape"))
    digest.update(content)


class Guard:
    """Remembers the judge as it is now, and tells later whether it is still the same."""

    def __init__(self, suite: Suite) -> None:
        self.suite = suite
        self.code_sha256 = code_digest()
        self._beside = _names_beside_the_code()
        self._python = own_installation()
        self._program = os.path.realpath(self._python.executable)
        self._stamps = self._python_stamps()
        self.python_sha256 = self._python_digest()

    def problem(self) -> str | None:
        """Why the judge is not the one that the run began with, or None."""
        try:
            digest = suite_digest(self.suite.root)
        except (ArenaError, OSError) as error:
            return f"ERR_SUITE_CHANGED: {error}"
        if digest != self.suite.digest:
            return "ERR_SUITE_CHANGED: the tasks are not the ones that this run began with"
        try:
            if code_digest() != self.code_sha256 or _names_beside_the_code() != self._beside:
                return "ERR_JUDGE_CHANGED: the code of the runner or of the graders was changed"
            if self._python_changed():
                return "ERR_JUDGE_CHANGED: Python or one of its libraries was changed"
        except OSError as error:
            return f"ERR_JUDGE_CHANGED: {error}"
        return None

    def _python_changed(self) -> bool:
        # A copy of the same program at another place would load the libraries of that place.
        if os.path.realpath(self._python.executable) != self._program:
            return True
        stamps = self._python_stamps()
        if stamps == self._stamps:
            return False
        # Another program may have touched a file without changing it, so the content decides.
        if self._python_digest() != self.python_sha256:
            return True
        self._stamps = stamps
        return False

    def _python_stamps(self) -> list[_Stamp]:
        return [_stamp(path) for path in self._python.files()]

    def _python_digest(self) -> str:
        digest = hashlib.sha256(f"{self._program}\0".encode("utf-8", "surrogateescape"))
        for path in self._python.files():
            _add(digest, str(path), path)
        return digest.hexdigest()


def _names_beside_the_code() -> list[str]:
    """Python also looks for packages, and for the plugins that packages announce, in the folder
    where ours lie. So a new name there can bring new code into the judge."""
    folders = {root.parent for root in CODE}
    return sorted(str(p) for folder in folders for p in folder.iterdir() if p.name not in IGNORED)
