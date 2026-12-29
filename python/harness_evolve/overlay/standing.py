"""How a checkout stands, asked without a word of its settings.

`git status` would run the filters that the settings name, and it believes marks such as "assume
unchanged". Here every file is read, and only its bytes and its mode count.
"""

from __future__ import annotations

import os
import stat
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.core.errors import CoreError
from harness_eval.core.objects import FILE, LINK, PROGRAM, REPOSITORY, Entry, Git, blob_id

from harness_evolve.overlay.names import QUIET
from harness_evolve.overlay.refusals import Refused

# Something that is no file of git: a folder, a pipe, a file with a conflict, a way through a link.
OTHER: Final = Entry("", "")
# What git has begun and nobody has ended, by the file that says so.
_BEGUN: Final = {
    "MERGE_HEAD": "merge",
    "CHERRY_PICK_HEAD": "cherry-pick",
    "REVERT_HEAD": "revert",
    "rebase-merge": "rebase",
    "rebase-apply": "rebase",
    "BISECT_LOG": "bisect",
    "index.lock": "index.lock",
}


@dataclass(frozen=True, slots=True)
class Look:
    # None: the checkout stands on no branch.
    branch: str | None
    commit: str
    # Files that are not what the commit says, on the disk or already chosen for the next commit.
    changed: tuple[str, ...]
    # Files that git neither knows nor leaves out.
    beside: tuple[str, ...]
    # Files with both sides of a conflict in them.
    conflicts: tuple[str, ...]
    # Files of which one version is chosen for the next commit and another one is on the disk.
    halves: tuple[str, ...]
    # Files that git has been told not to write here (`git sparse-checkout`). They are not deleted.
    left_out: tuple[str, ...]
    begun: str | None


def quiet(folder: Path, **more: str) -> Git:
    """The repository of a person. No program that its settings name is started by what is asked."""
    return Git(folder, **QUIET, **more)


def look(checkout: Path) -> Look:
    git = quiet(checkout)
    commit = git.commit()
    held, (chosen, skipped) = git.entries(commit), _chosen(git)
    changed = {path for path in {*held, *chosen} if held.get(path) != chosen.get(path)}
    here = {path: stands(checkout, path, entry) for path, entry in chosen.items()}
    left_out = {path for path in skipped if here[path] is None}
    edited = {path for path, entry in chosen.items() if here[path] != entry} - left_out
    everywhere = f"core.excludesFile={_left_out_everywhere(checkout)}"
    unknown = ("ls-files", "-z", "--others", "--exclude-standard")
    beside = git.ask("-c", everywhere, *unknown).split(b"\0")[:-1]
    return Look(
        branch=branch_of(git),
        commit=commit,
        changed=tuple(sorted(changed | edited)),
        beside=tuple(sorted(map(os.fsdecode, beside))),
        conflicts=tuple(sorted(path for path, entry in chosen.items() if entry == OTHER)),
        halves=tuple(sorted(changed & edited)),
        left_out=tuple(sorted(left_out)),
        begun=_begun(git),
    )


def _left_out_everywhere(checkout: Path) -> str:
    """The file that says what the git of the person leaves out in all of their repositories, such
    as `.DS_Store` or files with keys. `quiet` reads no settings of theirs, and without this one
    such a file would count as new. To ask for a setting starts no program."""
    done = subprocess.run(
        ["git", "-C", str(checkout), "config", "--type=path", "--get", "core.excludesFile"],
        capture_output=True, text=True, check=False,
    )  # fmt: skip
    if done.returncode == 0:
        return done.stdout.removesuffix("\n")
    settings = os.environ.get("XDG_CONFIG_HOME") or f"{os.environ.get('HOME', '')}/.config"
    return f"{settings}/git/ignore"


def branch_of(git: Git) -> str | None:
    try:
        name = git.line("symbolic-ref", "--quiet", "HEAD")
    except CoreError:
        return None  # It stands on a commit and on no branch.
    return name.removeprefix("refs/heads/")


def _chosen(git: Git) -> tuple[dict[str, Entry], set[str]]:
    """What the next commit would hold, and which of it git does not write on the disk."""
    found: dict[str, Entry] = {}
    skipped = set()
    for line in git.ask("ls-files", "--stage", "-t", "-z").split(b"\0")[:-1]:
        head, _, path = line.partition(b"\t")
        letter, mode, blob, stage = head.decode().split(" ")
        found[os.fsdecode(path)] = Entry(mode, blob) if stage == "0" else OTHER
        if letter == "S":
            skipped.add(os.fsdecode(path))
    return found, skipped


def _begun(git: Git) -> str | None:
    for name, what in _BEGUN.items():
        if os.path.lexists(git.line("rev-parse", "--path-format=absolute", "--git-path", name)):
            return what
    return None


def stands(root: Path, path: str, like: Entry) -> Entry | None:
    """What is on the disk under this name, as git would hold it. None: nothing. `like` is an entry
    of the same repository, which tells how its IDs are made."""
    place = root / path
    try:
        if not _is_below(root, path):
            return OTHER
        about = place.lstat()
        if stat.S_ISLNK(about.st_mode):
            return Entry(LINK, blob_id(os.fsencode(place.readlink()), like.blob))
        if not stat.S_ISREG(about.st_mode):
            return like if like.mode == REPOSITORY and place.is_dir() else OTHER
        mode = PROGRAM if about.st_mode & stat.S_IXUSR else FILE
        return Entry(mode, blob_id(place.read_bytes(), like.blob))
    except (FileNotFoundError, NotADirectoryError):
        return None
    except OSError as problem:
        raise Refused("ERR_OVERLAY_FILE", path, problem.strerror or "") from None


def _is_below(root: Path, path: str) -> bool:
    """A folder on the way that is a link leads to another place, and that is not ours."""
    way = root
    for name in path.split("/")[:-1]:
        way /= name
        if stat.S_ISLNK(way.lstat().st_mode):
            return False
    return True


def differences(old: Mapping[str, Entry], new: Mapping[str, Entry]) -> list[str]:
    return sorted(path for path in {*old, *new} if old.get(path) != new.get(path))
