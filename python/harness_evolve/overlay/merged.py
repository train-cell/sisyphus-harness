"""The release and the person's own commits together, as a tree of git. No file is touched here.

What was the same in the release under the overlay is the ground of both sides. So it does not
matter whether the public history was written anew meanwhile.
"""

from __future__ import annotations

import os
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import Entry, Git

from harness_evolve.overlay import project
from harness_evolve.overlay.commits import Own
from harness_evolve.overlay.names import QUIET
from harness_evolve.overlay.refusals import Refused

# A generated file can be as long as a book, and nobody reads that in a report.
_MOST_DIFF: Final = 64 << 10
_CONFLICT: Final = "CONFLICT"
_DIFF: Final = (
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--full-index",
)


@dataclass(frozen=True, slots=True)
class Conflict:
    """A file that both sides have changed, each in its own way."""

    path: str
    kinds: tuple[str, ...]
    # The commits of the person that touch it.
    own: tuple[Own, ...]
    mine: str
    theirs: str


@dataclass(frozen=True, slots=True)
class Sides:
    checkout: Path
    base: str
    tip: str
    release: str
    own: Sequence[Own]

    def conflicts(self, said: Mapping[str, tuple[str, ...]]) -> tuple[Conflict, ...]:
        touched = {one.commit: _paths_of(self._git, one) for one in self.own}
        return tuple(
            Conflict(
                path,
                kinds,
                tuple(one for one in self.own if path in touched[one.commit]),
                self._diff(self.tip, path),
                self._diff(self.release, path),
            )
            for path, kinds in sorted(said.items())
        )

    def own_protected(self, result: Mapping[str, Entry]) -> dict[str, tuple[Own, ...]]:
        """Protected files that are not as in the release, with the commits that have done it. The
        list is the one of the release: an own commit cannot take a file off it."""
        git = self._git
        theirs = git.entries(self.release)
        rules = _rules(git, self.release)
        paths = [path for path in {**theirs, **result} if theirs.get(path) != result.get(path)]
        found = [path for path in sorted(paths) if project.is_ring0(path, rules)]
        if not found:
            return {}
        touched = {one.commit: _paths_of(git, one) for one in self.own}
        return {
            path: tuple(one for one in self.own if path in touched[one.commit]) for path in found
        }

    @property
    def _git(self) -> Git:
        # A name with a star in it is a name and no pattern.
        return Git(self.checkout, GIT_LITERAL_PATHSPECS="1", **QUIET)

    def _diff(self, to: str, path: str) -> str:
        said = self._git.ask(*_DIFF, self.base, to, "--", path)
        text = said[:_MOST_DIFF].decode("utf-8", "replace")
        return text + (
            f"\n… {len(said) - _MOST_DIFF} more bytes\n" if len(said) > _MOST_DIFF else ""
        )


def together(git: Git, sides: Sides) -> tuple[str, dict[str, tuple[str, ...]]]:
    """The tree, and the files with a conflict: by path what git says is wrong. The tree has the
    marks of the conflicts in it then, so it is for nothing."""
    words = ("--write-tree", "-z", "--name-only", "--messages", f"--merge-base={sides.base}")
    is_clean, said = git.merged(*words, sides.tip, sides.release)
    tree, _, rest = os.fsdecode(said).partition("\0")
    if is_clean:
        return tree, {}
    names, _, messages = rest.partition("\0\0")
    found: dict[str, list[str]] = {name: [] for name in names.split("\0") if name}
    parts = iter(messages.split("\0"))
    for count in parts:
        if not count.isdigit():
            break
        paths = [next(parts) for _ in range(int(count))]
        kind, _ = next(parts), next(parts)
        if kind.startswith(_CONFLICT):
            for path in paths:
                found.setdefault(path, []).append(kind)
    return tree, {path: tuple(dict.fromkeys(kinds)) for path, kinds in found.items()}


def _paths_of(git: Git, one: Own) -> frozenset[str]:
    if len(one.parents) != 1:
        # A release that came earlier. What a person has solved in it stands in the result.
        return frozenset()
    words = ("diff-tree", "-r", "-z", "--name-only", "--no-renames", one.parents[0], one.commit)
    return frozenset(os.fsdecode(path) for path in git.ask(*words).split(b"\0")[:-1])


def _rules(git: Git, release: str) -> list[str]:
    try:
        text = git.ask("cat-file", "blob", f"{release}:{project.RING0}").decode("utf-8")
        return project.rules_in(text)
    except (CoreError, ValueError, KeyError, TypeError):
        raise Refused("ERR_INVALID_RELEASE_RULES", project.RING0) from None


def report(place: Path, name: str, found: Iterable[Conflict]) -> None:
    """For the person to read beside the files: whose change it is, and what each side has made."""
    parts = [f"# {name}: conflicts · συγκρούσεις\n"]
    for one in found:
        own = [f"- `{own.commit[:12]}` {own.change or ''} {own.title}" for own in one.own]
        parts += [
            f"## {one.path}\n",
            *(f"{kind}  " for kind in one.kinds),
            "\n### Yours · Δικά σου\n",
            *own,
            _fenced(one.mine),
            f"\n### {name}\n",
            _fenced(one.theirs),
        ]
    place.write_text("\n".join(parts) + "\n", encoding="utf-8")


def _fenced(diff: str) -> str:
    """A text can have such a mark itself, so ours is longer than its longest one."""
    mark = "`" * max(3, 1 + max((len(run) for run in _runs_of("`", diff)), default=0))
    return f"\n{mark}diff\n{diff.rstrip()}\n{mark}\n"


def _runs_of(letter: str, text: str) -> list[str]:
    other = "".join(one if one == letter else " " for one in text)
    return other.split()
