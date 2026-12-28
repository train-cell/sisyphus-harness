"""What a change of the files has in mind. It is written down before the first file is touched, so
that the next command knows it after a kill at any point.

The journal is a file like any other, and it says what is written where. So whoever reads it follows
only what this program can have written into it.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Final

from harness_eval.arena.errors import ArenaError
from harness_eval.arena.journal import write_atomically
from harness_eval.core.objects import FILE, LINK, PROGRAM, REPOSITORY, Entry

from harness_evolve.overlay.moves import sync
from harness_evolve.overlay.names import BRANCH, OURS, TIP
from harness_evolve.overlay.paths import FOLDER, is_safe, plain_path
from harness_evolve.overlay.refusals import Refused
from harness_evolve.overlay.standing import differences

JOURNAL: Final = "overlay-switch.json"
FORM: Final = 1
_ID: Final = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_KINDS: Final = (FILE, PROGRAM, LINK, REPOSITORY)
_OUR_NAME: Final = re.compile(rf"{re.escape(OURS)}[\w-]+(?:/[\w-]+)*")


@dataclass(frozen=True, slots=True)
class Ref:
    name: str
    # None: it is not there.
    old: str | None
    new: str | None


@dataclass(frozen=True, slots=True)
class Move:
    """`kind` is the command that asks for it, and `head` the branch on which the checkout stands
    afterwards."""

    kind: str
    old: str
    new: str
    refs: tuple[Ref, ...]
    head: str


@dataclass(frozen=True, slots=True)
class File:
    path: str
    old: Entry | None
    new: Entry | None
    spare: Path

    @property
    def some(self) -> Entry:
        """One of the two, for whoever needs an entry of this repository."""
        found = self.old or self.new
        assert found is not None
        return found


@dataclass(frozen=True, slots=True)
class Told:
    """What the journal says."""

    move: Move
    files: list[File]
    # What the index held when it began, as a digest.
    index: str
    # Paths that this disk takes for the name of another one here: `Readme` becomes `README`.
    twins: frozenset[str]
    # Folders on the way to one of the files. Some of them were a file, or become one.
    folders: frozenset[str]
    # Files that were the new ones before anything began, such as the edits of the person that
    # become a commit. They are nobody's to take back.
    there: frozenset[str]


def plan(
    wanted: Move, checkout: Path, index: str, old: Mapping[str, Entry], new: Mapping[str, Entry]
) -> dict[str, Any]:
    """What will stand in the journal. A repository of the person that is not in the new state stays
    in its folder, as with git: it can hold work that stands nowhere else."""
    return {
        "format": FORM,
        **asdict(wanted),
        "checkout": str(checkout),
        "index": index,
        "files": [
            [path, _told(old.get(path)), _told(new.get(path))]
            for path in differences(old, new)
            if path in new or old[path].mode != REPOSITORY
        ],
        "there": [],
    }


def write_down(place: Path, told: Mapping[str, Any]) -> None:
    try:
        write_atomically(place, json.dumps(told, indent=1) + "\n")
        sync(place.parent)
    except (OSError, ArenaError) as problem:
        # Nothing has begun, so the next command may not go on with it either.
        place.unlink(missing_ok=True)
        why = problem.strerror if isinstance(problem, OSError) else problem.message
        raise Refused("ERR_OVERLAY_FILE", str(place), why or "") from None


def read(place: Path, checkout: Path) -> Told:
    try:
        told = json.loads(place.read_text(encoding="utf-8"))
        if told["format"] == FORM and told["checkout"] == str(checkout):
            found = understood(told, checkout)
            if _is_ours(found):
                return found
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass  # intentionally ignored: it is said below, as for one of another checkout
    raise Refused("ERR_RECONCILE_JOURNAL", str(place), FOLDER)


def understood(told: Mapping[str, Any], checkout: Path) -> Told:
    """What goes away comes first, the deepest first, because a file can become a folder."""
    found = [
        File(path, _entry(old), _entry(new), checkout / FOLDER / str(number))
        for number, (path, old, new) in enumerate(told["files"])
    ]
    gone = sorted((one for one in found if one.new is None), key=_path, reverse=True)
    there = sorted((one for one in found if one.new is not None), key=_path)
    names = Counter(plain_path(one.path) for one in found)
    refs = tuple(Ref(**one) for one in told["refs"])
    return Told(
        Move(told["kind"], told["old"], told["new"], refs, told["head"]),
        [*gone, *there],
        told["index"],
        frozenset(one.path for one in found if names[plain_path(one.path)] > 1),
        frozenset(str(way) for one in found for way in PurePosixPath(one.path).parents),
        frozenset(told["there"]),
    )


def _is_ours(told: Told) -> bool:
    wanted = told.move
    commits = [wanted.old, wanted.new, *(at for ref in wanted.refs for at in (ref.old, ref.new))]
    return (
        wanted.head == BRANCH
        and any(ref.name == TIP and ref.new == wanted.new for ref in wanted.refs)
        and all(ref.name == TIP or _OUR_NAME.fullmatch(ref.name) for ref in wanted.refs)
        and all(at is None or _ID.fullmatch(at) for at in commits)
        and all(is_safe(one.path) and _are_known((one.old, one.new)) for one in told.files)
    )


def _are_known(entries: Iterable[Entry | None]) -> bool:
    there = [one for one in entries if one is not None]
    return there != [] and all(one.mode in _KINDS and _ID.fullmatch(one.blob) for one in there)


def _told(entry: Entry | None) -> list[str] | None:
    return None if entry is None else [entry.mode, entry.blob]


def _entry(told: list[str] | None) -> Entry | None:
    return None if told is None else Entry(*told)


def _path(one: File) -> str:
    return one.path
