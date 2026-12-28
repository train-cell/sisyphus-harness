"""The checkout in which an author writes a change of the program (plan §10.8 step 2).

It is one commit out of the objects of git, in a new folder among the temporary files, with the
libraries of the installation and without its history. What the change will be measured with is left
out. When the author has ended, the disk is read and not git: only what is named here can become a
part of the change, and everything that is strange ends it.
"""

from __future__ import annotations

import json
import os
import secrets
import unicodedata
from collections.abc import Collection, Mapping
from pathlib import Path
from typing import Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.objects import FILE, PROGRAM
from harness_eval.core.room import File, Room, Stand, tools_of
from harness_eval.core.tree import GONE, MODE, STRANGE
from harness_memory.distill.place import keep
from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure

UNFIT: Final = "ERR_PATCH_UNFIT"
RING0: Final = "ERR_RING0"
# The answers of the open tasks, the examples and what makes the unseen ones. Whoever writes the
# change does not see what it is tried with. The contracts stay, because tests of the program read
# them, and they are examples of an interface and no tasks.
LEFT_OUT: Final = ("evals/dev/", "evals/frozen/", "evals/generator/", "evals/experiments/")
MOST_BYTES: Final = 512 << 10
# What Python remembers of a file that it has read. It is never a part of a change.
_REMEMBERED: Final = ("__pycache__", ".pytest_cache")
_PLACES: Final = "core"
# The new tests may start kernels in there, and the address of a kernel is a path of at most 103
# bytes. The folder that macOS gives each user has a name of half that length.
_SHORT: Final = Path("/tmp").resolve()
_OTHER_MODE: Final = "{} may be started now, or not any more"

type Files = dict[str, File | None]


def is_left_out(path: str) -> bool:
    return path.startswith(LEFT_OUT)


def programs_of(checkout: Path) -> Path:
    """The folder with the programs that were built from this checkout and that run now."""
    if named := os.environ.get("HARNESS_KERNEL_BIN"):
        return Path(named).resolve().parent
    for profile in ("release", "debug"):
        place = checkout / ".cache/target" / profile
        if (place / "harness-kernel").is_file():
            return place
    raise EvolveFailure("ERR_NOT_BUILT", "the programs of this checkout are not built yet")


class Workplace:
    """One folder for each trial. Its name stands in the home of the owner before the folder is
    made, so that also a stop leaves none that nobody knows."""

    def __init__(self, app_home: Path, name: str, checkout: Path) -> None:
        self._kept = _kept(app_home, name)
        self._checkout = checkout

    def open(self, commit: str) -> Stand:
        """The base in a folder of its own. One that a stop has left is not used again."""
        self.close()
        self._kept.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        root = _SHORT / f"hc-{secrets.token_hex(8)}"
        keep(self._kept, str(root))
        root.mkdir(mode=0o700)
        tools = tools_of(self._checkout, programs_of(self._checkout))
        room = Room(self._checkout, root, tools, commit=commit, left_out=is_left_out)
        return room.stand("c", has_history=True)

    def close(self) -> None:
        if self._kept.is_file():
            _remove(self._kept)


def _kept(app_home: Path, name: str) -> Path:
    return app_home / "evolve" / _PLACES / f"{name}.json"


def _remove(kept: Path) -> None:
    root = Path(json.loads(kept.read_text(encoding="utf-8")))
    # The name comes out of a file of ours. All the same nothing else is ever removed by it.
    if root.parent == _SHORT and root.name.startswith("hc-"):
        remove_tree(root)
    kept.unlink()


def close_others(app_home: Path, needed: Collection[str]) -> None:
    """Takes away what a stop has left of a trial that has ended since."""
    for kept in (app_home / "evolve" / _PLACES).glob("*.json"):
        if kept.stem not in needed:
            _remove(kept)


def changes_in(stand: Stand) -> Files:
    """What the author has made of the base: the files that are new, changed or gone."""
    found: Files = {}
    size = 0
    for one in stand.strayed():
        if any(name in _REMEMBERED for name in one.path.split("/")):
            continue
        if one.fate == STRANGE:
            what = "a link, a second name of another file, or no file at all"
            raise EvolveFailure(UNFIT, f"{one.path} is {what}")
        if one.fate == MODE:
            raise EvolveFailure(UNFIT, _OTHER_MODE.format(one.path))
        if not unicodedata.is_normalized("NFC", one.path):
            raise EvolveFailure(UNFIT, f"the name {one.path!a} has letters in two parts")
        if one.fate == GONE:
            found[one.path] = None
            continue
        place = stand.tree / one.path
        size += place.lstat().st_size
        if size > MOST_BYTES:
            raise EvolveFailure(UNFIT, f"the change has more than {MOST_BYTES >> 10} KiB")
        mode = PROGRAM if place.lstat().st_mode & 0o111 else FILE
        known = stand.files.get(one.path)
        if known is None and mode == PROGRAM:
            raise EvolveFailure(UNFIT, f"{one.path} is a new program that can be started")
        if known is not None and mode != known.mode:
            raise EvolveFailure(UNFIT, _OTHER_MODE.format(one.path))
        found[one.path] = File(place.read_bytes(), mode)
    return found


def guard(system: KernelClient, checkout: Path, paths: Collection[str]) -> None:
    """The kernel says which files only a person changes. One of them ends the whole change: it is
    not repaired by leaving that file away. The kernel looks again when the change is proposed."""
    for path in sorted(paths):
        said = system.call("trust.check_ring0_path", {"path": str(checkout / path)})
        if said["is_ring0"]:
            raise EvolveFailure(RING0, f"only a person changes {path}")


def as_text(files: Mapping[str, File | None]) -> str:
    """For the answer that is kept over a stop."""
    told = {path: file and [file.mode, file.data.hex()] for path, file in files.items()}
    return json.dumps({"files": told})


def as_refusal(problem: EvolveFailure) -> str:
    return json.dumps({"code": problem.code, "message": problem.message})


def from_text(text: str) -> Files:
    kept = json.loads(text)
    if "files" not in kept:
        raise EvolveFailure(kept["code"], kept["message"])
    return {
        path: told and File(bytes.fromhex(told[1]), told[0]) for path, told in kept["files"].items()
    }
