"""The versions of the code that a check compares, each in a folder with a wall of its own.

So what the code of the candidate does in its folder changes nothing in the one of the base, and
nobody can make a test of the base fail to hide that one of the candidate does.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Callable, Collection, Iterator, Mapping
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
_PROOF: Final = re.compile(
    r"(?:packages|vendor)/[^/]+/test/.*|(?:python|scripts)/tests/.*|crates/[^/]+/tests/.*"
    r"|apps/[^/]+/(?:tests?|e2e)/.*"
)
_CALLED_A_TEST: Final = re.compile(r"(?:.*/)?[^/]+\.(?:test|spec)\.tsx?")
# No change of the code has a file in the folders of the tools: no step reads one, and no person.
_TOOLS: Final = frozenset({".git", ".cache", ".venv", "node_modules", "__pycache__"})
# Behind the wall Python looks in these two folders before it looks into its own library. One file
# there works in the place of any module, and `sitecustomize.py` before the first line of a step.
_FIRST_FOR_PYTHON: Final = ("", "python/")


@dataclass(frozen=True, slots=True)
class File:
    data: bytes
    mode: str


# What a candidate makes of each path. Nothing: the file is gone.
Change = Mapping[str, File | None]


def is_proof(path: str) -> bool:
    """A test, or something that only tests use."""
    return any(form.fullmatch(path) for form in (_PROOF, _CALLED_A_TEST))


def split(change: Change) -> tuple[Change, Change]:
    """The code of a change, and the tests that came with it."""
    code = {path: file for path, file in change.items() if not is_proof(path)}
    return code, {path: file for path, file in change.items() if is_proof(path)}


def misplaced(change: Change, base: Collection[str]) -> list[str]:
    """What stands where only a person puts something."""
    wrong = [
        f"{path} lies in a folder of the tools"
        for path in sorted(change)
        if not _TOOLS.isdisjoint(path.casefold().split("/"))
    ]
    wrong += [
        f"{path} is called a test, and no program of the tests looks there"
        for path in sorted(change)
        if _CALLED_A_TEST.fullmatch(path) and not _PROOF.fullmatch(path)
    ]
    for folder in _FIRST_FOR_PYTHON:
        known = {_first(path, folder) for path in base if path.startswith(folder)}
        wrong += [
            f"{path} is a new name in {folder or 'the top folder'}"
            for path in sorted(change)
            if path.startswith(folder) and _first(path, folder) not in known
        ]
    return wrong


def _first(path: str, folder: str) -> str:
    return path.removeprefix(folder).split("/", 1)[0]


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
    be another one than the last. `left_out` says of a path that nobody here may read it."""

    def __init__(
        self,
        checkout: Path,
        place: Path,
        tools: Tools,
        *,
        commit: str = "HEAD",
        left_out: Callable[[str], bool] = lambda _: False,
    ) -> None:
        self.git = Git(checkout)
        self.commit = self.git.commit(commit)
        whole = self.git.entries(self.commit)
        self.base = {path: entry for path, entry in whole.items() if not left_out(path)}
        self._checkout = checkout
        self._place = place
        self._tools = tools
        # Nothing of the installation but what it has fetched, and none of the other versions.
        open_ones = (PACKAGES, PYTHON, ".cache")
        self._hidden = [place, *(one for one in checkout.iterdir() if one.name not in open_ones)]

    def stand(self, name: str, *changes: Change, has_history: bool = False) -> Stand:
        """The base with these changes, one after the other. `has_history`: the base is a commit of
        a small repository there, so that the check script can ask what has changed."""
        folder = self._place / name
        folder.mkdir(mode=0o700)
        wall = build(folder, self._tools, self._hidden)
        tree = wall.folder / "tree"
        lay(self.git, self.base, tree)
        ours = {PYTHON, ".cache", ".git"} if has_history else {PYTHON, ".cache"}
        if has_history:
            _remember(tree)
        given = set(give_packages(self._checkout, tree))
        give_programs(self._tools.programs, tree / BUILT / "debug")
        found = Stand(tree, wall, dict(self.base), frozenset(ours | given))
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
