"""Where a new release comes from: a repository or a file of `git bundle` on this computer.

Nothing is fetched from a network. Whoever wants that does it with their own git first, and names
the folder here. Of the source only objects come, below one name of our own: no branch, no tag, no
setting and no hook.
"""

from __future__ import annotations

import os
import re
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError

from harness_evolve.overlay.names import BRANCH, OURS, TIP
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import quiet

# `https://…`, `ext::…` and `host:path` have this before the first slash. For a file with such a
# name a person can write `./a:b`.
_ADDRESS: Final = re.compile(r"[^/]*:")
_COMMIT: Final = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_PEELED: Final = "^{}"
_TAGS, _HEADS, _FETCHED = "refs/tags/", "refs/heads/", "refs/remotes/"
# Git would start a program for every other way to reach a repository.
_ONLY_FILES: Final = {"GIT_ALLOW_PROTOCOL": "file"}
_FETCH: Final = (
    # An object that is damaged or made to deceive does not come in.
    *("-c", "fetch.fsckObjects=true", "-c", "fetch.bundleURI="),
    *("fetch", "--quiet", "--no-tags", "--no-prune", "--no-write-fetch-head", "--refmap="),
    *("--no-recurse-submodules", "--no-auto-maintenance", "--no-write-commit-graph"),
)


@dataclass(frozen=True, slots=True)
class Release:
    # As the person has named it, or as its tag does.
    name: str
    commit: str


@dataclass(frozen=True, slots=True)
class Source:
    checkout: Path
    place: Path

    @classmethod
    def at(cls, checkout: Path, named: str, below: Path) -> Source:
        """`below`: the folder in which the person stands."""
        if _ADDRESS.match(named):
            # It could have a password in it, so it is not said again.
            raise Refused("ERR_INVALID_SOURCE_ADDRESS")
        place = below / named
        if not place.exists():
            raise Refused("ERR_NOT_FOUND_SOURCE", str(place))
        return cls(checkout, place.resolve())

    def names(self) -> dict[str, str]:
        """Every name in it with its commit, or with the object that the name has."""
        try:
            said = quiet(self.checkout, **_ONLY_FILES).ask("ls-remote", "--", str(self.place))
        except CoreError as problem:
            raise Refused("ERR_INVALID_SOURCE", str(self.place), problem.message) from None
        # Not `splitlines`: Unicode has other letters that end a line, and a name can have one.
        lines = [line.split("\t", 1) for line in os.fsdecode(said).split("\n") if "\t" in line]
        found = {name: commit for commit, name in lines}
        for name in [name for name in found if name.endswith(_PEELED)]:
            found[name.removesuffix(_PEELED)] = found.pop(name)
        return found

    def fetch(self, release: str | None, under: str, own: Collection[str] = ()) -> Release:
        """Its objects come into the checkout, where only the name `under` leads to them. `own`: the
        commits of the overlay. The source can be this very checkout, or a copy of it, and what the
        person has made is no release: the next real one would take it out of the files again."""
        names = self.names()
        theirs = self._releases(names, own)
        wanted = self._default(names, theirs) if release is None else self._named(names, release)
        try:
            commit = self._comes(wanted, under)
        except CoreError as problem:
            if not self._is_short():
                raise Refused("ERR_INVALID_SOURCE", str(self.place), problem.message) from None
            try:
                # Its objects are here now. When the older commits are too, git takes it.
                commit = self._comes(wanted, under)
            except CoreError:
                raise Refused("ERR_INVALID_SOURCE_SHORT", str(self.place)) from None
        if TIP in names and commit in own and commit not in theirs.values():
            raise self._choose(theirs, "ERR_INVALID_SOURCE_OWN")
        # A bundle of one release says its tag and not to which commit the tag leads.
        chosen = wanted.removeprefix(_TAGS) if wanted.startswith(_TAGS) else None
        return Release(release or chosen or _tag_of(names, commit) or commit[:12], commit)

    def _comes(self, wanted: str, under: str) -> str:
        git = quiet(self.checkout, **_ONLY_FILES)
        git.ask(*_FETCH, "--", str(self.place), f"+{wanted}:{under}")
        return git.commit(under)

    def _is_short(self) -> bool:
        """`git clone --depth` leaves the older commits out. To take those of it that are there
        would make the repository of the person a short one too."""
        try:
            return quiet(self.place).line("rev-parse", "--is-shallow-repository") == "true"
        except CoreError:
            return False  # A file of `git bundle` is no folder.

    def _releases(self, names: Mapping[str, str], own: Collection[str]) -> dict[str, str]:
        """What a person can choose here. An own commit is a release when the project has taken it
        in: then a tag leads to it, or a branch that was fetched. A branch of this computer does
        not say that, because the person can have put the own commits on any of them."""
        found = {}
        for name, commit in names.items():
            is_overlay = name == f"{_HEADS}{BRANCH}" or (
                name.startswith(_FETCHED) and name.endswith(f"/{BRANCH}")
            )
            is_own = commit in own and not name.startswith((_TAGS, _FETCHED))
            if not (name.split("/")[-1] == "HEAD" or name.startswith(OURS) or is_overlay or is_own):
                found[name] = commit
        return found

    def _default(self, names: Mapping[str, str], theirs: Mapping[str, str]) -> str:
        """What the source itself stands on. A bundle of one release has only that one."""
        if TIP in names and names.get("HEAD") == names[TIP]:
            raise self._choose(theirs, "ERR_INVALID_SOURCE_OWN")
        if "HEAD" in names:
            return "HEAD"
        if len(names) == 1:
            return next(iter(names))
        raise self._choose(theirs, "ERR_INVALID_SOURCE_NAME")

    def _choose(self, theirs: Mapping[str, str], code: str) -> Refused:
        shown = [re.sub(rf"^(?:{_TAGS}|{_HEADS}|{_FETCHED})", "", name) for name in theirs]
        return Refused(code, str(self.place), *sorted(shown))

    def _named(self, names: Mapping[str, str], release: str) -> str:
        for below in (_TAGS, _HEADS, _FETCHED, ""):
            if f"{below}{release}" in names:
                return f"{below}{release}"
        if _COMMIT.fullmatch(release):
            return release
        # The beginning of a commit, when a name leads to it.
        if re.fullmatch(r"[0-9a-f]{7,}", release):
            found = {name for name, commit in names.items() if commit.startswith(release)}
            if len({names[name] for name in found}) == 1:
                return min(found)
        raise Refused("ERR_NOT_FOUND_IN_SOURCE", release, str(self.place))


def _tag_of(names: Mapping[str, str], commit: str) -> str | None:
    found = [name for name, at in names.items() if at == commit and name.startswith(_TAGS)]
    return min(found).removeprefix(_TAGS) if found else None
