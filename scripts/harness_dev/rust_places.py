"""The Cargo workspaces of the project: the one of the root, and one for each app that has programs
of its own. An app keeps a lock file of its own, so its libraries never reach the kernel."""

from __future__ import annotations

import sys
import tomllib
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from harness_dev.repo import CheckError

SYSTEMS = {"darwin": "macos", "linux": "linux", "win32": "windows"}
ONLY_ON = " is only checked on "


@dataclass(frozen=True)
class RustPlace:
    """One workspace. `systems` are those on which it can be built; None is all of them."""

    manifest: Path
    # Its folder from the root, without a slash at the end. Empty for the root itself.
    folder: str
    systems: tuple[str, ...] | None

    @property
    def is_checked_here(self) -> bool:
        return self.systems is None or SYSTEMS.get(sys.platform) in self.systems


def rust_places(root: Path) -> list[RustPlace]:
    """Every workspace, the one of the root first. None when the project has no Rust at all."""
    if not (root / "Cargo.toml").is_file():
        return []
    apps = sorted(root.glob("apps/*/Cargo.toml"))
    return [
        RustPlace(root / "Cargo.toml", "", None),
        *(RustPlace(one, one.parent.relative_to(root).as_posix(), systems_of(one)) for one in apps),
    ]


def systems_of(manifest: Path) -> tuple[str, ...] | None:
    """What `[workspace.metadata.harness] systems` says. A name that nobody knows would switch the
    checks of an app off everywhere, so it is refused."""
    where = "/".join(manifest.parts[-3:])
    try:
        found: Any = tomllib.loads(manifest.read_text(encoding="utf-8"))
        for member in ("workspace", "metadata", "harness"):
            found = found.get(member, {})
        systems = found.get("systems")
    except (tomllib.TOMLDecodeError, AttributeError) as error:
        raise CheckError(f"{where}: systems cannot be read: {error}") from None
    if systems is None:
        return None
    known = set(SYSTEMS.values())
    if not isinstance(systems, list) or not systems or any(one not in known for one in systems):
        raise CheckError(f"{where}: systems has to be a list out of {', '.join(sorted(known))}")
    return tuple(systems)


def left_out_in(notes: Iterable[str]) -> list[str]:
    """The same out of the notes of many steps, each app once."""
    parts = (part for note in notes for part in note.split("; ") if ONLY_ON in part)
    return list(dict.fromkeys(parts))


def left_out_here(places: list[RustPlace]) -> str:
    """Says which apps are not checked on this system, or nothing."""
    return "; ".join(
        f"{place.folder}{ONLY_ON}{', '.join(place.systems or ())}"
        for place in places
        if not place.is_checked_here
    )
