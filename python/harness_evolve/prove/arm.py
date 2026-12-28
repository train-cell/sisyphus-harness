"""The two versions as the arena runs them (plan §11.3). They are the same program with the same
model, and only the folder with the parts differs. The names of the folders say nothing.
"""

from __future__ import annotations

import json
import secrets
import tempfile
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Final

from harness_eval.arena.adapters import Arm, load_arms
from harness_eval.arena.cleanup import remove_tree
from harness_eval.gate.trial import ARMS, CANDIDATE, version_of
from harness_memory.distill.place import keep
from harness_protocol.client import KernelClient

from harness_evolve.errors import EvolveFailure
from harness_evolve.observe.record import Json
from harness_evolve.propose.part import version_files

PLACE: Final = "{part}"
FILE: Final = "arms.json"
PLACES: Final = "places.json"


type Files = Mapping[str, bytes]


@dataclass(frozen=True, slots=True)
class Tried:
    """An arm of the arena (docs/guides/ARENA.md). `{part}` in its command is a folder that has the
    files of each part below the name of the part. `is_live`: the owner has said that a real model
    may be asked."""

    arm: Json
    is_live: bool = False

    def __post_init__(self) -> None:
        command = self.arm.get("command")
        if not isinstance(command, list) or not any(PLACE in str(word) for word in command):
            raise EvolveFailure("ERR_ARM", f"the command of the arm has no {PLACE}")

    @property
    def is_paid(self) -> bool:
        """What a model on this computer uses has no price."""
        return self.arm.get("local") is not True

    # intentionally empty: a part of the store needs nothing
    def prepare(self, folder: Path, places: Places, old: Files, new: Files) -> None:
        """Whatever the versions need beside their files, before the first attempt and again after a
        stop."""

    def where(self, place: str) -> str:
        """What stands for `{part}` when the files of a version lie in this folder."""
        return place

    def check(self, places: Places, old: Files, new: Files) -> None:
        """No attempt has changed what the next one works with."""
        places.check(old, new)

    def arms(self, folder: Path, places: Places, versions: Mapping[str, str | None]) -> list[Arm]:
        """The old version twice, so that its noise is seen, and the new one."""
        entries = []
        for name in ARMS:
            which = self.where(places.new if name == CANDIDATE else places.old)
            command = [str(word).replace(PLACE, which) for word in self.arm["command"]]
            label = version_of(self.arm["version"], versions[name])
            entries.append({**self.arm, "name": name, "version": label, "command": command})
        keep(folder / FILE, entries)
        return load_arms(folder / FILE)


def below(artifact_id: str, files: Mapping[str, bytes]) -> dict[str, bytes]:
    """The files of a part as an arm gets them."""
    return {f"{artifact_id}/{path}": data for path, data in files.items()}


def below_all(system: KernelClient, home: Path, items: Mapping[str, str]) -> dict[str, bytes]:
    """The files of these versions of parts, each below the name of its part."""
    found: dict[str, bytes] = {}
    for artifact_id, sha256 in items.items():
        wish: Json = {"artifact_id": artifact_id, "sha256": sha256}
        manifest = system.call("store.get_manifest", wish)
        found |= below(artifact_id, version_files(home, manifest))
    return found


@dataclass(frozen=True, slots=True)
class Places:
    """Folders in the temporary folder of the system, below one that nobody can list."""

    root: str
    old: str
    new: str
    attempts: str

    @staticmethod
    def of(folder: Path) -> Places:
        """The arena goes on only with the same commands, so after a stop they are the same ones."""
        kept = folder / PLACES
        if not kept.is_file():
            root = Path(tempfile.gettempdir()).resolve() / f"harness-{secrets.token_hex(16)}"
            names = [str(root / secrets.token_hex(16)) for _ in range(3)]
            keep(kept, asdict(Places(str(root), *names)))
        return Places(**json.loads(kept.read_text(encoding="utf-8")))

    def open(self, old: Mapping[str, bytes], new: Mapping[str, bytes]) -> None:
        root = Path(self.root)
        root.mkdir(mode=0o700, exist_ok=True)
        root.chmod(0o700)
        Path(self.attempts).mkdir(mode=0o700, exist_ok=True)
        for place, files in ((self.old, old), (self.new, new)):
            lay(Path(place), files)
        self.check(old, new)
        # Who knows a name can go through. Nobody can ask which names there are.
        root.chmod(0o100)

    def check(self, old: Mapping[str, bytes], new: Mapping[str, bytes]) -> None:
        """A program that writes into its part writes for the attempts after it."""
        for place, files in ((self.old, old), (self.new, new)):
            check_laid(Path(place), files)

    def close(self) -> None:
        remove_tree(Path(self.root))


def lay(place: Path, files: Mapping[str, bytes]) -> None:
    """The whole folder or nothing of it. One that is there already stays."""
    if not place.exists():
        _write(place.parent / "next", files)
        (place.parent / "next").rename(place)


def check_laid(place: Path, files: Mapping[str, bytes]) -> None:
    there = {
        str(path.relative_to(place)): path.read_bytes() if path.is_file() else None
        for path in place.rglob("*")
        if path.is_symlink() or not path.is_dir()
    }
    if there != dict(files):
        text = "the arm has changed the part that it was tried with"
        raise EvolveFailure("ERR_ARM_WROTE", text)


def _write(folder: Path, files: Mapping[str, bytes]) -> None:
    remove_tree(folder)
    folder.mkdir(mode=0o700)
    for name, data in files.items():
        target = folder / name
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        target.write_bytes(data)
    # A script of a part is started with its program, so it needs no bit of its own.
    for path in (*folder.rglob("*"), folder):
        path.chmod(0o500 if path.is_dir() else 0o400)
