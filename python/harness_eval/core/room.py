"""The versions of the code that a check compares, each in a folder with a wall of its own.

So what the code of the candidate does in its folder changes nothing in the one of the base, and
nobody can make a test of the base fail to hide that one of the candidate does.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import Entry, Git, blob_id
from harness_eval.core.tree import Difference, lay, look, put
from harness_eval.core.wall import BUILT, Said, Tools, Wall, build

PACKAGES, PYTHON, KERNEL = "node_modules", ".venv", "harness-kernel"
# The person who reads the history of such a folder is the check script, and nobody else.
NAMED: Final = {
    "GIT_AUTHOR_NAME": "base",
    "GIT_AUTHOR_EMAIL": "base@example.com",
    "GIT_COMMITTER_NAME": "base",
    "GIT_COMMITTER_EMAIL": "base@example.com",
}
# Only where the programs of the tests look. A folder of the code can be called `test` too, and then
# it is code: somebody has to make mistakes in it, and the old tests have to see it.
PROOF: Final = re.compile(
    r"(?:packages|vendor)/[^/]+/test/.*|(?:python|scripts)/tests/.*|crates/[^/]+/tests/.*"
    r"|apps/[^/]+/(?:tests?|e2e)/.*"
)
# Tests too, and only the full check runs them (`harness_dev.steps`): those of the release, of the
# guides and of the desktop app, with everything beside them. No program of the judge asks one.
ELSEWHERE: Final = re.compile(r"(?:packaging|docs/guides/check|apps/desktop/[^/]+)/tests/.*")
CALLED_A_TEST: Final = re.compile(r"(?:.*/)?[^/]+\.(?:test|spec)\.tsx?")
# What a change is measured with, and what is known about its right answers. Whoever writes a change
# does not see it (`harness_evolve.core.workplace`), and no code of a change works beside it.
MEASURES: Final = ("evals/dev/", "evals/frozen/", "evals/generator/", "evals/experiments/")


@dataclass(frozen=True, slots=True)
class File:
    data: bytes
    mode: str


# What a candidate makes of each path. Nothing: the file is gone.
Change = Mapping[str, File | None]


def is_proof(path: str) -> bool:
    """A test, or something that only tests use."""
    return any(form.fullmatch(path) for form in (PROOF, CALLED_A_TEST))


def is_elsewhere(path: str) -> bool:
    return ELSEWHERE.fullmatch(path) is not None


def split(change: Change) -> tuple[Change, Change]:
    """The code of a change, and the tests that came with it."""
    code = {path: file for path, file in change.items() if not is_proof(path)}
    return code, {path: file for path, file in change.items() if is_proof(path)}


def is_a_measure(path: str) -> bool:
    return path.startswith(MEASURES)


@dataclass(frozen=True, slots=True)
class Stand:
    """One version. `files`: what has to stand there, as git would name it."""

    tree: Path
    wall: Wall
    files: dict[str, Entry]
    ours: frozenset[str]

    def write(self, change: Change) -> None:
        for path, file in change.items():
            place = self.tree / path
            place.unlink(missing_ok=True)
            if file is None:
                self.files.pop(path, None)
                _clear(place.parent, self.tree)
            else:
                put(place, file.data, file.mode)
                like = next(iter(self.files.values())).blob if self.files else "0" * 40
                self.files[path] = Entry(file.mode, blob_id(file.data, like))

    def strayed(self) -> list[Difference]:
        """What stands there and should not, or the other way round."""
        return look(self.tree, self.files, self.ours)

    def hidden(self, change: Change) -> list[str]:
        """The files of a change that git does not name here, by a rule of the base or by one that
        came with the change. The steps that read ask git for the files, so they see none."""
        words = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--"]
        paths = [path for path, file in change.items() if file is not None]
        if not paths:
            return []
        listed = Git(self.tree).ask("--literal-pathspecs", *words, *paths)
        return sorted(map(os.fsdecode, listed.split(b"\0")[:-1]))

    def run(self, words: list[str], limit_s: float, **more: str) -> Said:
        return self.wall.run(words, self.tree, limit_s, **more)


def _clear(folder: Path, top: Path) -> None:
    """Git knows no empty folder."""
    while folder != top and not any(folder.iterdir()):
        folder.rmdir()
        folder = folder.parent


def tools_of(checkout: Path, programs: Path) -> Tools:
    """The libraries of Rust lie where `scripts/env.sh` puts them: beside the first checkout."""
    common = Git(checkout).line("rev-parse", "--path-format=absolute", "--git-common-dir")
    return Tools(checkout, programs, Path(common).parent / ".cache")


class Room:
    """All versions of one check, below a folder that nobody else can read. `commit` when it has to
    be another one than the last. `base` has not what a change is measured with, and `whole` has
    everything."""

    def __init__(self, checkout: Path, place: Path, tools: Tools, *, commit: str = "HEAD") -> None:
        self.git = Git(checkout)
        self.commit = self.git.commit(commit)
        self.whole = self.git.entries(self.commit)
        self.base = {path: entry for path, entry in self.whole.items() if not is_a_measure(path)}
        self._checkout = checkout
        self._place = place
        self._tools = tools
        # Nothing of the installation but what it has fetched, and none of the other versions.
        open_ones = (PACKAGES, PYTHON, ".cache")
        self._hidden = [place, *(one for one in checkout.iterdir() if one.name not in open_ones)]

    def stand(
        self, name: str, *changes: Change, has_history: bool = False, is_whole: bool = False
    ) -> Stand:
        """The base with these changes, one after the other. `has_history`: the base is a commit of
        a small repository there, so that the check script can ask what has changed. `is_whole`:
        what a change is measured with lies there too, for the steps that only read."""
        folder = self._place / name
        folder.mkdir(mode=0o700)
        wall = build(folder, self._tools, self._hidden)
        tree = wall.folder / "tree"
        base = self.whole if is_whole else self.base
        lay(self.git, base, tree)
        ours = {PYTHON, ".cache", ".git"} if has_history else {PYTHON, ".cache"}
        if has_history:
            _remember(tree)
        given = set(give_packages(self._checkout, tree))
        give_programs(self._tools.programs, tree / BUILT / "debug")
        found = Stand(tree, wall, dict(base), frozenset(ours | given))
        for change in changes:
            found.write(change)
        return found


def _remember(tree: Path) -> None:
    git = Git(tree, **NAMED)
    git.ask("init", "-q", "-b", "main")
    # A file that `.gitignore` names can still belong to the base.
    git.ask("add", "-A", "-f")
    git.ask("commit", "-q", "--no-verify", "--no-gpg-sign", "-m", "base")
    git.ask("checkout", "-q", "-b", "candidate")
    # The environment for Python is a link here, and `.gitignore` names a folder.
    (tree / ".git/info/exclude").write_text(f"/{PYTHON}\n", encoding="utf-8")


def give_packages(checkout: Path, tree: Path) -> Iterator[str]:
    """The libraries of the installation, without a copy. The packages of this repository stand
    among them as links that name them by the way there, so here they are those of this tree."""
    (tree / PYTHON).symlink_to((checkout / PYTHON).resolve())
    places = [tree, *(path.parent for path in tree.glob("*/*/package.json"))]
    for folder in places:
        below = folder.relative_to(tree)
        source = checkout / below / PACKAGES
        if source.is_dir():
            _give(source, folder / PACKAGES)
            yield (below / PACKAGES).as_posix()


def give_programs(source: Path, target: Path) -> None:
    """A copy for each version. By a second name of the same file, a test could change the kernel of
    the installation. On the disks of macOS a copy takes no room and no time."""
    target.mkdir(mode=0o700, parents=True)
    is_mac = sys.platform == "darwin"
    copy = ["/bin/cp", "-c"] if is_mac else ["/bin/cp", "--reflink=auto"]
    programs = [
        str(file) for file in source.iterdir() if file.is_file() and os.access(file, os.X_OK)
    ]
    done = subprocess.run([*copy, *programs, str(target)], capture_output=True, check=False)
    if done.returncode != 0 or not (target / KERNEL).is_file():
        raise CoreError("ERR_TOOLS", "the programs of this kernel cannot be copied")


def _give(source: Path, target: Path) -> None:
    target.mkdir(mode=0o700)
    for child in source.iterdir():
        name = target / child.name
        if child.is_symlink():
            name.symlink_to(child.readlink())
        elif child.name.startswith("@") and child.is_dir():
            _give(child, name)
        elif child.name in (".pnpm", ".bin") or not child.name.startswith("."):
            name.symlink_to(child.resolve())
