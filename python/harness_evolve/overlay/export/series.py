"""The changes that leave, written anew on the release: one commit for each, with the name that the
person has given for it, with one day for all of them, and with nothing else that git knows.

It is made in an empty repository in a temporary folder, which only reads the objects of the
checkout. Nothing of it stays there.
"""

from __future__ import annotations

import os
import re
import tempfile
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import Git

from harness_evolve.overlay.commits import Own, title_of
from harness_evolve.overlay.names import QUIET
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet

_PATCH: Final = (
    *("format-patch", "-1", "--stdout", "--no-signature", "--no-stat", "--binary", "--full-index"),
    *("--no-renames", "--no-ext-diff", "--no-textconv", "--zero-commit", "--no-numbered"),
    *("--no-encode-email-headers", "--no-attach", "--no-thread", "--no-notes", "--no-base"),
)
# `Signed-off-by: …` and our own lines at the end say who and which, and not what.
_TRAILERS: Final = re.compile(r"(?:\n+[A-Za-z][A-Za-z0-9-]*: \S.*)+\s*\Z")
# With one of these at its beginning a line of the message would end it for `git am`. In the first
# line it would take another author or another title out of it.
_ENDS_IT: Final = re.compile(
    r"^(?=---|diff |Index: |From |-+ *(?:>8|8<|>%|%<))|\A(?=(?i:from|date|subject):)", re.MULTILINE
)


@dataclass(frozen=True, slots=True)
class Leaves:
    """One commit as it leaves. `own`: what it was here."""

    commit: str
    parent: str
    title: str
    own: tuple[Own, ...]
    paths: tuple[str, ...]


class Series:
    def __init__(self, folder: Path, checkout: Path, name: str, mail: str) -> None:
        source = quiet(checkout)
        letters = "sha1" if len(source.commit()) == 40 else "sha256"
        Git(folder).ask("init", "-q", "--bare", f"--object-format={letters}")
        day = f"{datetime.now(UTC):%Y-%m-%d}T00:00:00Z"
        signs = {
            f"GIT_{who}_{what}": said
            for who in ("AUTHOR", "COMMITTER")
            for what, said in (("NAME", name), ("EMAIL", mail), ("DATE", day))
        }
        borrowed = {"GIT_ALTERNATE_OBJECT_DIRECTORIES": str(source.objects())}
        self.folder = folder
        self._env = {**borrowed, **QUIET, **signs}
        self.git = Git(folder, **self._env)

    def sign(self) -> str:
        """The name and the address as git writes them: it takes some signs away from their ends."""
        try:
            said = self.git.line("var", "GIT_AUTHOR_IDENT")
        except CoreError:
            raise Refused("ERR_INVALID_SIGN_NAME") from None
        return said.rsplit(" ", 2)[0]

    # ---------- what leaves ----------

    def one_by_one(self, base: str, own: Sequence[Own]) -> list[Leaves]:
        """The oldest first. A change that the release has already brings nothing."""
        found: list[Leaves] = []
        at = base
        for one in own:
            tree = self._with(at, one, own)
            if tree != self.git.tree_of(at):
                found.append(self._commit(at, tree, one.message, (one,)))
                at = found[-1].commit
        return found

    def as_one(self, base: str, tip: str, own: Sequence[Own]) -> list[Leaves]:
        tree = self.git.tree_of(tip)
        if tree == self.git.tree_of(base):
            return []
        titles = [f"- {one.title}" for one in own]
        what = own[0].title if len(own) == 1 else f"{len(own)} changes that belong together"
        return [self._commit(base, tree, "\n".join([what, "", *titles]), tuple(own))]

    def _with(self, at: str, one: Own, own: Sequence[Own]) -> str:
        words = ("--write-tree", "-z", "--name-only", "--no-messages")
        is_clean, said = self.git.merged(*words, f"--merge-base={one.commit}^", at, one.commit)
        tree, *paths = os.fsdecode(said).split("\0")
        if is_clean:
            return tree
        raise Refused("ERR_RECONCILE_EXPORT", one.title, *sorted({path for path in paths if path}))

    def _commit(self, parent: str, tree: str, message: str, own: tuple[Own, ...]) -> Leaves:
        text = message_for(message)
        words = ("commit-tree", "-p", parent, "-F", "-", tree)
        commit = self.git.line(*words, given=text.encode())
        names = self.git.ask("diff-tree", "-r", "-z", "--name-only", "--no-renames", parent, commit)
        paths = tuple(os.fsdecode(path) for path in names.split(b"\0")[:-1])
        return Leaves(commit, parent, text.split("\n", 1)[0], own, paths)

    def patch(self, one: Leaves) -> bytes:
        return self.git.ask(*_PATCH, one.commit)

    # ---------- what somebody else gets ----------

    def applied(self, base: str, patches: Sequence[bytes]) -> Iterator[str]:
        """The tree after each patch, as `git am` makes it out of the files."""
        with tempfile.TemporaryDirectory(prefix="hi-", dir=self.folder) as folder:
            index = Git(self.folder, GIT_INDEX_FILE=str(Path(folder) / "index"), **self._env)
            index.ask("read-tree", base)
            for patch in patches:
                index.ask("apply", "--cached", "--whitespace=nowarn", given=patch)
                yield index.line("write-tree")

    def changed(self, old: str, new: str) -> dict[str, tuple[str | None, str, bytes]]:
        """What comes with a tree: the mode of each file, its bytes, and its blob before."""
        before, after = self.git.entries(old), self.git.entries(new)
        new_ones = {path: entry for path, entry in after.items() if before.get(path) != entry}
        data: Mapping[str, bytes] = dict(self.git.blobs({one.blob for one in new_ones.values()}))
        return {
            path: (before[path].blob if path in before else None, entry.mode, data[entry.blob])
            for path, entry in new_ones.items()
        }


def message_for(message: str) -> str:
    """The title, and what it does."""
    text = _TRAILERS.sub("", "\n" + message.replace("\r\n", "\n").strip()).strip()
    title, _, rest = text.partition("\n")
    said = _ENDS_IT.sub(" ", rest.strip())
    return "\n\n".join(part for part in (title_of(title), said) if part) + "\n"


@contextmanager
def series(checkout: Path, name: str, mail: str, below: Path) -> Iterator[Series]:
    with tempfile.TemporaryDirectory(prefix="hx-", dir=below) as folder:
        yield Series(Path(folder).resolve(), checkout, name, mail)


def chosen(own: Sequence[Own], names: Sequence[str]) -> list[Own]:
    """The oldest first. `own` has the newest first. Without names it is everything that counts."""
    counts = [
        one
        for one in reversed(own)
        if one.release is None and not one.is_out and not one.takes_back
    ]
    if not names:
        return counts
    found: dict[str, Own] = {}
    for name in names:
        # The last one of a change that was taken back and put there again.
        fits = [
            one
            for one in counts
            if name == one.change or (len(name) >= 7 and one.commit.startswith(name))
        ]
        if not fits:
            raise Refused("ERR_NOT_FOUND_IN_OVERLAY", name)
        found[fits[-1].commit] = fits[-1]
    if merge := next((one for one in found.values() if len(one.parents) != 1), None):
        raise Refused("ERR_INVALID_EXPORT_MERGE", merge.title)
    return [one for one in counts if one.commit in found]


__all__ = ["CoreError", "Leaves", "Series", "chosen", "message_for", "series"]
