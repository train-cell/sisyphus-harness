"""The program as it is and as it would be, side by side for the arena (plan §10.8 step 8).

A part of the store is a folder that the program reads. A change of the program is the program: so
for each version there is a whole checkout of the same commit, one with the files of the change, and
`{part}` in the command of the arm is that checkout. Nothing else differs between the arms.
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.cleanup import remove_tree
from harness_eval.core.check import run_steps
from harness_eval.core.objects import FILE, Entry, blob_id
from harness_eval.core.room import Change, File, Room, tools_of
from harness_eval.core.tree import look
from harness_memory.distill.place import keep

from harness_evolve.core.workplace import is_left_out, programs_of
from harness_evolve.errors import EvolveFailure
from harness_evolve.prove.arm import Places, Tried
from harness_evolve.suites import ROOT

# The commit that both versions come from. It stands in the folder of the trial.
BASE: Final = "base.json"
BUILD_S: Final = 3600.0
_READY: Final = "ready"
_OURS: Final = frozenset({".cache", ".venv", ".git"})

type Files = Mapping[str, bytes]


@dataclass(frozen=True, slots=True)
class CoreTried(Tried):
    checkout: Path = ROOT

    def prepare(self, folder: Path, places: Places, old: Files, new: Files) -> None:
        kept = folder / BASE
        with _open(Path(places.root)) as root:
            room = self._room(root, json.loads(kept.read_text()) if kept.is_file() else "HEAD")
            for place_of_it in (kept, root / BASE):
                keep(place_of_it, room.commit)
            for place, change in self._versions(room, places, old, new):
                name = Path(self._stand(place)).name
                if (root / f"{name}.{_READY}").is_file():
                    continue
                remove_tree(root / name)
                is_rust = any(path.startswith("crates/") for path in change)
                stand = room.stand(name, change, has_history=is_rust)
                if is_rust:
                    step = run_steps(stand, ["build-rust"], BUILD_S)["steps"]["build-rust"]
                    if step["status"] == "failed":
                        raise EvolveFailure("ERR_NOT_BUILT", f"no program: {step['note']}")
                (root / f"{name}.{_READY}").touch()

    def where(self, place: str) -> str:
        return f"{self._stand(place)}/tree"

    def check(self, places: Places, old: Files, new: Files) -> None:
        places.check(old, new)
        with _open(Path(places.root)) as root:
            room = self._room(root, json.loads((root / BASE).read_text(encoding="utf-8")))
            for place, change in self._versions(room, places, old, new):
                tree = Path(self.where(place))
                wanted = dict(room.base)
                for path, file in change.items():
                    wanted.pop(path, None)
                    if file is not None:
                        like = next(iter(room.base.values())).blob
                        wanted[path] = Entry(file.mode, blob_id(file.data, like))
                given = {f"{one.relative_to(tree)}" for one in tree.glob("*/*/node_modules")}
                if strayed := look(tree, wanted, _OURS | given | {"node_modules"}):
                    text = f"the arm has changed the program that it was tried with: {strayed[0]}"
                    raise EvolveFailure("ERR_ARM_WROTE", text)

    @staticmethod
    def _stand(place: str) -> str:
        return f"{place}-t"

    def _room(self, root: Path, commit: str) -> Room:
        tools = tools_of(self.checkout, programs_of(self.checkout))
        # What the change is measured with is not there, for no version.
        return Room(self.checkout, root, tools, commit=commit, left_out=is_left_out)

    @staticmethod
    def _versions(
        room: Room, places: Places, old: Files, new: Files
    ) -> Iterator[tuple[str, Change]]:
        """What each version makes of the commit. The old one is the commit, as the kernel has
        seen when the change was proposed, and it is laid out in the same way all the same."""
        yield places.old, {}
        before, after = ({path.split("/", 1)[1]: data for path, data in one.items()}
                         for one in (old, new))  # fmt: skip
        change: dict[str, File | None] = dict.fromkeys(before.keys() - after.keys())
        for path, data in after.items():
            if before.get(path) != data:
                known = room.base.get(path)
                change[path] = File(data, known.mode if known else FILE)
        yield places.new, change


@contextmanager
def _open(root: Path) -> Iterator[Path]:
    """Nobody can list the folder with both versions, and for a moment we have to."""
    root.chmod(0o700)
    try:
        yield root
    finally:
        root.chmod(0o100)
