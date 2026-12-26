"""Where skills come from: the ones that come with the harness, the ones that the store has, and the
ones of the project in front of us. Each is read in place.
"""

from __future__ import annotations

import os
from collections.abc import Iterable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

from harness_protocol.client import KernelError

from harness_memory.curator import skill
from harness_memory.curator.skill import Skill
from harness_memory.errors import MemoryFailure
from harness_memory.vault.files import NOT_THERE, folder_below
from harness_memory.vault.index import Caller, Json

BUILT_IN: Final = "built-in"
INSTALLED: Final = "installed"
PROJECT: Final = "project"
# The folders of a project in which programs like this one look for skills.
OF_A_PROJECT: Final = (".agents/skills", ".claude/skills")
PAGE: Final = 200


@dataclass(frozen=True, slots=True)
class Problem:
    """A folder that is no usable skill. The person sees it; the AI does not."""

    where: str
    code: str
    reason: str


@dataclass(slots=True)
class Shelf:
    skills: list[Skill] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)

    def take(self, root: Path, folder: str, *, skill_id: str, source: str) -> Skill | None:
        try:
            found = skill.read(root, folder, skill_id=skill_id, source=source)
        except MemoryFailure as problem:
            self.problems.append(Problem(str(root / folder), problem.code, problem.message))
            return None
        self.skills.append(found)
        return found

    def folders(self, root: Path, place: str) -> list[str]:
        """The folders in `root/place` that have a skill file, by name. A link is passed over. One
        that we may not look into is there too, so that reading it says why."""
        found = []
        try:
            with folder_below(root, place.split("/") if place else []) as handle:
                with os.scandir(handle) as entries:
                    names = [entry.name for entry in entries if entry.is_dir(follow_symlinks=False)]
                for name in names:
                    with suppress(FileNotFoundError, NotADirectoryError):
                        with suppress(PermissionError):
                            os.stat(f"{name}/{skill.FILE}", dir_fd=handle, follow_symlinks=False)
                        found.append(name)
        except OSError as problem:
            # No such folder, or a link in its place: then there are no skills here.
            if problem.errno not in NOT_THERE:
                reason = os.strerror(problem.errno or 0)
                self.problems.append(Problem(str(root / place), "ERR_SKILL", reason))
            return []
        return sorted(found)


class Sources:
    """All places at once. `defaults` is the folder `defaults/skills` of the harness."""

    def __init__(self, app_home: Path, defaults: Path, system: Caller) -> None:
        self._store = app_home / "store" / "artifacts"
        self._defaults = defaults
        self._system = system

    def read(
        self,
        project_root: Path | None = None,
        versions: Mapping[str, str] | None = None,
        parts: Path | None = None,
    ) -> Shelf:
        """Every skill that there is now. A project has to be one that the person trusts: its texts
        go to the AI. `versions` has the digest of another version than the live one, or "" when the
        store shall give none. `parts` is the folder of a trial: what is in it is in no store, so
        the versions are read from there, each below the ID of its skill."""
        shelf = Shelf()
        others = versions or {}
        places = [(name, self._store, f"{name}/live") for name in self.live() if name not in others]
        for name, sha256 in others.items():
            if sha256:
                at = (self._store, f"{name}/versions/{sha256}") if parts is None else (parts, name)
                places.append((name, *at))
        installed = {
            found.id
            for name, root, place in sorted(places)
            if (found := shelf.take(root, place, skill_id=name, source=INSTALLED))
        }
        for name in shelf.folders(self._defaults, ""):
            # A newer version of a skill that comes with the harness keeps its ID and takes its
            # place.
            if f"skill.{name}" not in installed:
                shelf.take(self._defaults, name, skill_id=f"skill.{name}", source=BUILT_IN)
        for place in OF_A_PROJECT:
            if project_root is None:
                break
            owner = place.split("/")[0].removeprefix(".")
            for name in shelf.folders(project_root, place):
                # The project is walked from its root, so a link in it leads nowhere.
                shelf.take(
                    project_root,
                    f"{place}/{name}",
                    skill_id=f"project.{owner}.{name}",
                    source=PROJECT,
                )
        return shelf

    def live(self) -> list[str]:
        """The IDs of the skills in the store that have a version in use."""
        entries = pages(self._system, "store.list_artifacts")
        return [
            entry["artifact_id"]
            for entry in entries
            if entry["current_sha256"] is not None and self._is_skill(entry)
        ]

    def _is_skill(self, entry: Json) -> bool:
        ref = {"artifact_id": entry["artifact_id"], "sha256": entry["current_sha256"]}
        try:
            manifest = self._system.call("store.get_manifest", ref)
        except KernelError as problem:
            if problem.code == "ERR_NOT_FOUND":
                return False  # It was put away since the list was made.
            raise
        return bool(manifest["kind"] == "skill")


def pages(caller: Caller, method: str) -> Iterable[Json]:
    """The items of a list of the kernel, whatever its length is."""
    cursor: str | None = None
    while True:
        page = caller.call(method, {"limit": PAGE, "cursor": cursor})
        yield from page["items"]
        cursor = page["next_cursor"]
        if cursor is None:
            return
