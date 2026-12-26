"""What the memory program offers about skills, and the work that a schedule starts."""

from __future__ import annotations

import os
import re
import time
from collections.abc import Callable
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from harness_memory.curator.catalog import Catalog
from harness_memory.curator.choose import Chooser
from harness_memory.curator.consolidate import Consolidator
from harness_memory.curator.curator import Curator
from harness_memory.curator.shelf import Sources
from harness_memory.curator.skill import FILE
from harness_memory.curator.tokens import Tokens
from harness_memory.curator.words import Words
from harness_memory.errors import MemoryFailure
from harness_memory.vault import Caller, Vault
from harness_memory.vault.index import Json

# The skills that come with the harness, when it runs from its own folder.
DEFAULTS: Final = Path(__file__).parents[3] / "defaults" / "skills"
# For so long the skills are not read again. Every request of a turn sees the same ones.
FRESH_SECONDS: Final = 5.0
FILES: Final = 200
SKILL_ID: Final = re.compile(r"skill\.[A-Za-z0-9][A-Za-z0-9_-]{0,120}")
SHA256: Final = re.compile(r"[0-9a-f]{64}")


class Desk:
    """Each public method is one operation of the program (`harness_memory.worker`)."""

    def __init__(
        self, app_home: Path, defaults: Path, vault: Vault, system: Caller, owner: Caller | None
    ) -> None:
        self._sources = Sources(app_home, defaults, system)
        self._curator = Curator(self._sources, system, owner)
        self._consolidator = Consolidator(vault, system)
        self._words = Words(system)
        self._system = system
        self._read: dict[str, tuple[float, Catalog, Chooser]] = {}
        self._versions: tuple[dict[str, str], str] = ({}, "")

    @property
    def operations(self) -> list[Callable[..., Json]]:
        return [
            self.skills, self.choose_skill, self.open_skill,
            self.pin_skill, self.archive_skill, self.restore_skill,
            self.review_skills, self.consolidate,
        ]  # fmt: skip

    def _now(
        self, project_root: str, versions: Json | None = None, parts: str = ""
    ) -> tuple[Catalog, Chooser]:
        """The skills as they are now, or were a moment ago. `versions` names skills of which a
        session has another version than the live one, each with its digest or "" for none. The
        versions of a trial are in the folder `parts` and in no store."""
        others = versions_in(versions or {})
        if (others, parts) != self._versions:
            self._read.clear()
            self._versions = (others, parts)
        read = self._read.get(project_root)
        if read is not None and time.monotonic() - read[0] < FRESH_SECONDS:
            return read[1], read[2]
        root = Path(project_root) if project_root else None
        if root is not None and not root.is_absolute():
            raise MemoryFailure("ERR_SCHEMA_PATTERN", "project_root is a whole path")
        folder = Path(parts) if parts else None
        if folder is not None and not folder.is_absolute():
            raise MemoryFailure("ERR_SCHEMA_PATTERN", "parts is a whole path")
        shelf = self._sources.read(root, others, folder)
        catalog = Catalog(shelf, self._curator.accounts(), self._curator.put_away())
        chooser = Chooser(catalog, self._words)
        # One project at a time is enough: another one is read when somebody asks for it.
        self._read = {project_root: (time.monotonic(), catalog, chooser)}
        return catalog, chooser

    def skills(self, project_root: str = "", model_id: str = "") -> Json:
        """The part of the prompt about skills, and all of them for the person. `project_root` is
        the folder of a project that the person trusts, and `model_id` the model that reads it."""
        self._read.clear()
        catalog, _ = self._now(project_root)
        count = Tokens(self._system, model_id)
        listing = asdict(catalog.listing(count.at_most))
        return {
            "listing": listing | {"counted_with": count.counted_with},
            "skills": [
                {
                    "skill": skill.id, "name": skill.name, "description": skill.description,
                    "source": skill.source, "only_by_name": skill.only_by_name,
                    "asks_for": list(skill.asks_for), **catalog.standing(skill),
                }
                for skill in catalog.skills
            ],
            # A person can bring these back.
            "away": [one for one in catalog.away() if SKILL_ID.fullmatch(one)],
            "problems": [asdict(problem) for problem in catalog.problems],
        }  # fmt: skip

    def choose_skill(
        self, request: str, project_root: str = "", versions: Json | None = None, parts: str = ""
    ) -> Json:
        return asdict(self._now(project_root, versions, parts)[1].choose(request))

    def open_skill(
        self,
        skill: str,
        project_root: str = "",
        asked_by_person: bool = False,
        model_id: str = "",
        versions: Json | None = None,
        parts: str = "",
    ) -> Json:
        """The text of a skill, when it is used. What the skill asks for gives it no right."""
        found = self._now(project_root, versions, parts)[0].find(skill)
        if found.only_by_name and not asked_by_person:
            raise MemoryFailure("ERR_DENIED", f"only a person calls {found.name}")
        return {
            "skill": found.id, "name": found.name, "source": found.source,
            "folder": str(found.folder), "text": found.body,
            "tokens": Tokens(self._system, model_id).at_most(found.body),
            "files": _files(found.folder), "sha256": found.sha256,
        }  # fmt: skip

    # What a person decides

    def pin_skill(self, skill: str, pinned: bool) -> Json:
        return self._changed(self._curator.pin(skill, pinned, datetime.now(UTC)))

    def archive_skill(self, skill: str) -> Json:
        return self._changed(self._curator.archive(skill, datetime.now(UTC)))

    def restore_skill(self, skill: str) -> Json:
        return self._changed(self._curator.restore(skill, datetime.now(UTC)))

    # What a schedule starts

    def review_skills(self) -> Json:
        return self._changed(asdict(self._curator.review(datetime.now(UTC))))

    def consolidate(self, project: str) -> Json:
        return asdict(self._consolidator.run(project))

    def _changed(self, answer: Json) -> Json:
        self._read.clear()
        return answer


def versions_in(given: Json) -> dict[str, str]:
    """The digest of a version by the ID of its skill. Both become names of folders."""
    for skill, sha256 in given.items():
        is_version = isinstance(sha256, str) and (sha256 == "" or SHA256.fullmatch(sha256))
        if not (SKILL_ID.fullmatch(skill) and is_version):
            raise MemoryFailure("ERR_SCHEMA_PATTERN", "versions names a skill and a digest")
    return dict(given)


def _files(folder: Path) -> list[str]:
    """The other files of a skill, by their path in it. Links are not followed."""
    found: list[str] = []
    for here, _, names in os.walk(folder):
        found += [str((Path(here) / name).relative_to(folder)) for name in names]
        if len(found) > FILES:
            break
    return sorted(set(found) - {FILE})[:FILES]
