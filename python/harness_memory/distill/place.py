"""Where the students find what they are given: far from the results, the examples and each other.

A student can go up from its work folder and from the folder of the skill. If those stood in the
folder of the round, it would come to the work of the runs before it, which holds solved examples,
and the arm without the skill would come to the skill. So they stand in the temporary folder of the
system, below one folder that nobody can list, under names that nobody can guess.

This is no sandbox. A program that searches the whole disk finds more (docs/guides/ARENA.md).
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from harness_eval.arena.cleanup import remove_tree


def keep(place: Path, value: Any) -> None:
    """Writes a JSON file that is there whole or not at all, also after a kill."""
    beside = place.with_suffix(".new")
    with beside.open("w", encoding="utf-8") as file:
        json.dump(value, file, ensure_ascii=False, indent=1)
        file.flush()
        os.fsync(file.fileno())
    beside.replace(place)


@dataclass(frozen=True, slots=True)
class Places:
    root: str
    with_skill: str
    without: str
    attempts: str

    @staticmethod
    def of(folder: Path) -> Places:
        """The places of a round. After a crash they are the same ones: the arena goes on only with
        the same commands."""
        kept = folder / "places.json"
        if not kept.is_file():
            root = Path(tempfile.gettempdir()).resolve() / f"harness-{secrets.token_hex(16)}"
            names = [str(root / secrets.token_hex(16)) for _ in range(3)]
            keep(kept, asdict(Places(str(root), *names)))
        return Places(**json.loads(kept.read_text(encoding="utf-8")))

    def open(self, skill: Path) -> None:
        """Puts the skill there. What a run before a crash left is taken as it is."""
        root, given = Path(self.root), Path(self.with_skill)
        root.mkdir(mode=0o700, exist_ok=True)
        root.chmod(0o700)
        for empty in (self.without, self.attempts):
            Path(empty).mkdir(mode=0o700, exist_ok=True)
        if not given.exists():
            beside = root / "new"
            remove_tree(beside)
            shutil.copytree(skill, beside)
            beside.rename(given)
        for path in (*given.rglob("*"), given, Path(self.without)):
            path.chmod(0o500 if path.is_dir() else 0o400)
        # Who knows a name can go through. Nobody can ask which names there are.
        root.chmod(0o100)

    def close(self) -> None:
        remove_tree(Path(self.root))
