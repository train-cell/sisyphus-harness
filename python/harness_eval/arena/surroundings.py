"""What lies around an attempt, and whether a program changed it: the folders of the user that are
watched, the suite, the results, the journal, the judge, and the rights of the folders above all of
these.

The look comes right after each program, so a change is the doing of that program and never of the
next one.
"""

from __future__ import annotations

import os
from collections.abc import Collection
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path

from harness_eval.arena.cleanup import remove_tree
from harness_eval.arena.errors import ArenaError
from harness_eval.arena.evidence import evidence_folder
from harness_eval.arena.ground import Ground
from harness_eval.arena.guard import Guard
from harness_eval.arena.journal import TOUCHED, Journal
from harness_eval.arena.watch import Entry, changed, folders_in, snapshot

STREAMS = ("stdout", "stderr")


@dataclass(frozen=True)
class Changes:
    """`outside`: what a program did outside its folder; it was put back, or it hurts nobody else.
    `broken`: what cannot be undone, so that the whole run is not valid any more."""

    outside: tuple[str, ...]
    broken: tuple[str, ...]


@dataclass(frozen=True)
class Surroundings:
    out: Path
    journal: Journal
    guard: Guard
    watch: tuple[Path, ...] = ()
    ground: Ground = field(default_factory=Ground)

    def check_readable(self) -> None:
        """Refuse a run that could not notice a change in what the user wants to be watched."""
        snapshot((*self.watch, self.guard.suite.root))

    def look(self, name: str) -> dict[str, Entry]:
        """`name` is the evidence folder of the attempt. What stood there at the start can be read,
        because `ground` gives it its rights back. Only an arm adds a folder that nobody may read.
        That is told as its write, and it must not keep the next arm from its turn."""
        folders = (*self.watch, self.guard.suite.root, self.out)
        # The copies of the output grow while the arm runs.
        copies = (evidence_folder(self.out, name) / stream for stream in STREAMS)
        return snapshot(folders, skip=(*self.journal.own_files, *copies), gaps=True)

    def before(self, run_folder: Path, name: str) -> dict[str, Entry]:
        """How everything is before the first program of an attempt."""
        found = self.look(name)
        # The evidence folder of this attempt is made anew after the arm, so it is not among them.
        own = evidence_folder(self.out, name)
        watched = [folder for folder in folders_in(found) if folder != own]
        self.ground.stand_on(run_folder, own.parent, self.guard.suite.root, *watched)
        return found

    def changes(
        self, before: dict[str, Entry], run_folder: Path, ours: Collection[str], name: str
    ) -> Changes:
        """What changed since `before`. The rights of folders and the journal are put back. `ours`
        are the names that belong into the folder of the run."""
        outside = self.ground.mend()
        strangers = sorted(_names_in(run_folder) - set(ours))
        outside += [f"ERR_OUTSIDE_WRITE: {run_folder / stranger}" for stranger in strangers]
        if self.journal.restore():
            outside.append(TOUCHED)
        paths = changed(before, self.look(name))
        outside += [f"ERR_OUTSIDE_WRITE: {path}" for path in paths]
        broken: list[str] = []
        own = evidence_folder(self.out, name)
        kept = f"{own.parent}{os.sep}"
        if any(path in before and path.startswith(kept) and path != str(own) for path in paths):
            broken.append("ERR_EVIDENCE_CHANGED: the evidence of an attempt was changed")
        # An added folder would look like the evidence of an attempt that nobody knows.
        for path in map(Path, paths):
            if str(path) not in before and path.parent == own.parent and path != own:
                with suppress(ArenaError):
                    remove_tree(path)
        problem = self.guard.problem()
        if problem is not None:
            broken.append(problem)
        return Changes(tuple(outside), tuple(broken))


def _names_in(folder: Path) -> set[str]:
    try:
        return set() if folder.is_symlink() else {path.name for path in folder.iterdir()}
    except OSError:
        # intentionally ignored: it is gone or shut, and `ground` has said that already
        return set()
