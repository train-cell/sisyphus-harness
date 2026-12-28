"""Reads one commit out of the objects of git, and nothing else of the repository.

A checkout would run what the settings of the person name: filters, hooks, a program that watches
the files. So nothing is checked out. Git gives the names and the bytes, and we write the files.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import tempfile
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError

FILE, PROGRAM, LINK, REPOSITORY = "100644", "100755", "120000", "160000"
# The search path of the kernel names only the folders of the system.
WHERE: Final = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
ALONE: Final = {
    "PATH": "/usr/bin:/bin",
    "HOME": "/nonexistent",
    "LC_ALL": "C",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_SYSTEM": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_TERMINAL_PROMPT": "0",
    "GIT_OPTIONAL_LOCKS": "0",
    # Another object cannot stand in for the one that was asked for.
    "GIT_NO_REPLACE_OBJECTS": "1",
    # A repository that has only a part of its objects would ask the network for the others.
    "GIT_NO_LAZY_FETCH": "1",
}
LIMIT_S: Final = 300.0
_FULL: Final = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_LINE: Final = re.compile(rb"(\d{6}) (blob|commit) ([0-9a-f]+)\t(.+)", re.DOTALL)


@dataclass(frozen=True, slots=True)
class Entry:
    """One file as git knows it. `blob` is the ID of its bytes."""

    mode: str
    blob: str


Tree = Mapping[str, Entry]


def _program() -> str:
    found = shutil.which("git", path=WHERE)
    if found is None:
        raise CoreError("ERR_GIT", "git is not there")
    return found


class Git:
    """One repository, by its own folder."""

    def __init__(self, folder: Path, **more: str) -> None:
        self._folder = folder
        # One that lies in the folder of another project does not become a part of it.
        self._env = {**ALONE, "GIT_CEILING_DIRECTORIES": str(folder.resolve().parent), **more}

    def ask(self, *words: str, given: bytes = b"") -> bytes:
        code, said, why = self._asked(words, given)
        if code != 0:
            raise CoreError("ERR_GIT", f"git {words[0]}: {why}")
        return said

    def merged(self, *words: str) -> tuple[bool, bytes]:
        """What `git merge-tree` says, and whether it is without a conflict. A conflict is an answer
        and no failure."""
        code, said, why = self._asked(("merge-tree", *words), b"")
        if code not in (0, 1):
            raise CoreError("ERR_GIT", f"git merge-tree: {why}")
        return code == 0, said

    def _asked(self, words: tuple[str, ...], given: bytes) -> tuple[int, bytes, str]:
        try:
            done = subprocess.run(
                [_program(), "-C", str(self._folder), "-c", "core.fsmonitor=false", *words],
                input=given,
                env=self._env,
                capture_output=True,
                timeout=LIMIT_S,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as problem:
            raise CoreError("ERR_GIT", f"git {words[0]}: {type(problem).__name__}") from None
        why = done.stderr.decode("utf-8", "replace").strip()[-300:]
        return done.returncode, done.stdout, why

    def line(self, *words: str, given: bytes = b"") -> str:
        return self.ask(*words, given=given).decode("utf-8", "replace").strip()

    def commit(self, name: str = "HEAD") -> str:
        """The full ID of a commit."""
        found = self.line("rev-parse", "--verify", "--end-of-options", f"{name}^{{commit}}")
        if _FULL.fullmatch(found) is None:
            raise CoreError("ERR_GIT", "this checkout has no commit")
        return found

    def tree_of(self, commit: str) -> str:
        return self.line("rev-parse", "--verify", "--end-of-options", f"{commit}^{{tree}}")

    def objects(self) -> Path:
        """The folder with the objects. A worktree has the one of its project."""
        return Path(self.line("rev-parse", "--path-format=absolute", "--git-path", "objects"))

    def entries(self, commit: str) -> dict[str, Entry]:
        found: dict[str, Entry] = {}
        for line in self.ask("ls-tree", "-r", "-z", "--full-tree", commit).split(b"\0")[:-1]:
            told = _LINE.fullmatch(line)
            if told is None:
                raise CoreError("ERR_GIT", "git names a file in a way that nobody knows")
            mode, _, blob, path = told.groups()
            found[os.fsdecode(path)] = Entry(mode.decode(), blob.decode())
        return found

    def blobs(self, names: Iterable[str]) -> Iterator[tuple[str, bytes]]:
        """The bytes of many blobs, one after the other."""
        with tempfile.TemporaryFile() as asked:
            asked.write("".join(f"{name}\n" for name in names).encode())
            asked.seek(0)
            command = [_program(), "-C", str(self._folder), "cat-file", "--batch"]
            with subprocess.Popen(
                command,
                stdin=asked,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                env=self._env,
            ) as running:
                assert running.stdout is not None
                while head := running.stdout.readline():
                    words = head.split()
                    if len(words) != 3 or words[1] != b"blob":
                        running.kill()
                        raise CoreError("ERR_GIT", "the repository has not every file of the base")
                    size = int(words[2])
                    data = running.stdout.read(size + 1)
                    if len(data) != size + 1:
                        raise CoreError("ERR_GIT", "git ended in the middle of a file")
                    yield words[0].decode(), data[:-1]
            if running.returncode != 0:
                raise CoreError("ERR_GIT", f"git cat-file ended with {running.returncode}")


def blob_id(data: bytes, like: str) -> str:
    """The ID that git gives to these bytes. `like` is any ID of the same repository, because there
    are repositories with SHA-1 and others with SHA-256."""
    return _digest(b"blob", data, len(like))


def _digest(kind: bytes, data: bytes, letters: int) -> str:
    text = b"%s %d\0%s" % (kind, len(data), data)
    # Git has chosen it for names, and nothing here trusts it for more.
    if letters == 40:
        return hashlib.sha1(text, usedforsecurity=False).hexdigest()
    return hashlib.sha256(text).hexdigest()


def tree_id(tree: Tree) -> str:
    """The ID that git gives to a folder with exactly these files."""
    letters = len(next(iter(tree.values())).blob) if tree else 40
    inside: dict[str, dict[str, Entry]] = {}
    here: list[tuple[bytes, bytes]] = []
    for path, entry in tree.items():
        first, _, rest = path.partition("/")
        if rest:
            inside.setdefault(first, {})[rest] = entry
        else:
            name = os.fsencode(first)
            line = b"%s %s\0%s" % (entry.mode.encode(), name, bytes.fromhex(entry.blob))
            here.append((name, line))
    for first, below in inside.items():
        name = os.fsencode(first)
        # A folder has its place in the order as if its name ended with a stroke.
        here.append((name + b"/", b"40000 %s\0%s" % (name, bytes.fromhex(tree_id(below)))))
    return _digest(b"tree", b"".join(line for _, line in sorted(here)), letters)
