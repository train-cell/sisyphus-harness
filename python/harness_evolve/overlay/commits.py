"""The commits of the overlay: how they are read, and how a new one is made.

A commit is made in an empty repository of our own that writes into the objects of the checkout. So
the settings, the hooks and the drivers of the person's repository count for nothing, and their
index and files are not touched. Until a branch names it, nobody sees such a commit.
"""

from __future__ import annotations

import os
import re
import tempfile
from collections.abc import Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Final

from harness_eval.core.objects import Entry, Git

from harness_evolve.overlay.names import CHANGE, FROM, IDENTITY, QUIET, RELEASE, TAKES_BACK, VERSION
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet

_TRAILER: Final = re.compile(
    rf"^({CHANGE}|{VERSION}|{TAKES_BACK}|{RELEASE}|{FROM}): (\S.*)$", re.MULTILINE
)
# What `git revert` writes, which a person can use as well as our command.
_REVERTS: Final = re.compile(r"^This reverts commit ([0-9a-f]{40}|[0-9a-f]{64})\b", re.MULTILINE)
_FIELDS: Final = "%H%x00%P%x00%ct%x00%B%x00"
_LONGEST_TITLE: Final = 72


@dataclass(frozen=True, slots=True)
class Own:
    """A commit of the overlay that is no release. `change` is the ID of a change of the harness."""

    commit: str
    parents: tuple[str, ...]
    seconds: int
    message: str
    change: str | None = None
    version: str | None = None
    takes_back: str | None = None
    release: str | None = None
    came_from: str | None = None
    # Another commit has taken it back, and nobody has taken back that one.
    is_out: bool = False

    @property
    def title(self) -> str:
        return self.message.strip().split("\n", 1)[0]


def history(checkout: Path, base: str, tip: str) -> list[Own]:
    """The newest first. The commits of a release are not in it, also not those of an earlier one:
    a public history that was written anew does not have them any more."""
    ends = {base}
    while True:
        found = _between(checkout, ends, tip)
        earlier = {one.came_from for one in found if one.came_from} - ends
        if not earlier:
            break
        ends |= earlier
    out: set[str] = set()
    for one in found:
        # The one that takes back is younger, so whether it still counts is known by now.
        if one.takes_back is not None and one.commit not in out:
            out.add(one.takes_back)
    return [replace(one, is_out=one.commit in out) for one in found]


def _between(checkout: Path, ends: Iterable[str], tip: str) -> list[Own]:
    # Whatever the settings of the repository say: here everything is read as UTF-8.
    letters = "--encoding=UTF-8"
    words = ("rev-list", "--topo-order", "--no-commit-header", letters, f"--format={_FIELDS}", tip)
    said = quiet(checkout).ask(*words, *(f"^{end}" for end in sorted(ends)))
    parts = said.decode("utf-8", "replace").split("\0")[:-1]
    return [_own(*parts[at : at + 4]) for at in range(0, len(parts), 4)]


def _own(commit: str, parents: str, seconds: str, message: str) -> Own:
    said = dict(_TRAILER.findall(message))
    reverts = _REVERTS.search(message)
    return Own(
        commit.strip(),
        tuple(parents.split()),
        int(seconds),
        message.strip(),
        said.get(CHANGE),
        said.get(VERSION),
        said.get(TAKES_BACK) or (reverts and reverts[1]) or None,
        said.get(RELEASE),
        _commit_in(said.get(FROM)),
    )


def _commit_in(text: str | None) -> str | None:
    """Git gets it as a word, so it has to be one."""
    return text if text and re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", text) else None


def title_of(text: str) -> str:
    """The first line, cut between two words."""
    line = " ".join((text.strip().split("\n", 1)[0]).split()) or "a change without a name"
    if len(line) <= _LONGEST_TITLE:
        return line
    cut = line[: _LONGEST_TITLE - 1]
    return (cut.rsplit(" ", 1)[0] if " " in cut else cut).rstrip(" ,.;:") + "…"


def message_of(title: str, text: Sequence[str], **said: str) -> str:
    """`said` has the lines at the end by which the commit is known again."""
    names = {
        "change": CHANGE,
        "version": VERSION,
        "takes_back": TAKES_BACK,
        "release": RELEASE,
        "came_from": FROM,
    }
    # A line of the text that looks like one of ours says nothing.
    plain = [_TRAILER.sub(r"\1 \2", part.strip()) for part in text if part.strip()]
    lines = [f"{names[name]}: {' '.join(value.split())}" for name, value in said.items()]
    return "\n\n".join([title_of(title), *plain, *(["\n".join(lines)] if lines else [])]) + "\n"


class Maker:
    def __init__(self, folder: Path, checkout: Path) -> None:
        own = quiet(checkout)
        self._place = folder
        letters = "sha1" if len(own.commit()) == 40 else "sha256"
        Git(folder).ask("init", "-q", "--bare", f"--object-format={letters}")
        self._env = {"GIT_OBJECT_DIRECTORY": str(own.objects()), **QUIET, **IDENTITY}
        self._git = Git(folder, **self._env)
        self._indexes = 0

    def _index(self) -> Git:
        """A new and empty one."""
        self._indexes += 1
        place = self._place / f"index-{self._indexes}"
        return Git(self._place, GIT_INDEX_FILE=str(place), **self._env)

    def tree(self, base: str, changes: Mapping[str, tuple[str, bytes] | None]) -> str:
        """The tree of a commit with these files instead: a mode and the bytes, or None for one that
        goes away."""
        index = self._index()
        index.ask("read-tree", base)
        nothing = "0" * len(base)
        lines = []
        # A file can become a folder, so what goes away goes first.
        for path, file in sorted(changes.items(), key=lambda one: one[1] is not None):
            if file is None:
                entry = Entry("0", nothing)
            else:
                stored = index.line("hash-object", "-w", "--stdin", "--no-filters", given=file[1])
                entry = Entry(file[0], stored)
            lines.append(f"{entry.mode} {entry.blob}\t".encode() + os.fsencode(path) + b"\0")
        index.ask("update-index", "-z", "--index-info", given=b"".join(lines))
        return index.line("write-tree")

    def patched(self, base: str, patch: bytes) -> str:
        index = self._index()
        index.ask("read-tree", base)
        index.ask("apply", "--cached", "--whitespace=nowarn", given=patch)
        return index.line("write-tree")

    def commit(self, tree: str, parents: Sequence[str], message: str) -> str:
        words = [word for parent in parents for word in ("-p", parent)]
        return self._git.line("commit-tree", *words, "-F", "-", tree, given=message.encode())

    @property
    def git(self) -> Git:
        return self._git

    def without(self, tip: str, commit: str) -> str:
        """The tree of `tip` as if this commit had never been made. What came after it stays, and
        when that touches the same lines nobody but a person can say what is right."""
        words = ("--write-tree", "-z", "--name-only", "--no-messages", f"--merge-base={commit}")
        is_clean, said = self._git.merged(*words, tip, f"{commit}^")
        first, *paths = said.decode("utf-8", "surrogateescape").split("\0")
        if is_clean:
            return first
        raise Refused("ERR_RECONCILE_CONFLICT", *sorted({path for path in paths if path}))


@contextmanager
def maker(checkout: Path) -> Iterator[Maker]:
    with tempfile.TemporaryDirectory(prefix="ho-") as folder:
        yield Maker(Path(folder).resolve(), checkout)
