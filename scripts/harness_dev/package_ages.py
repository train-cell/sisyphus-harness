"""No package that came out less than a day ago (plan §0 rule 5, §16.3). pnpm has this rule itself
(`minimumReleaseAge`), and cargo and uv have none. The list of the registry that cargo keeps has the
time of every version, and `uv.lock` that of every file, so nothing is asked over the network."""

from __future__ import annotations

import json
import os
import tomllib
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

from harness_dev.rust_places import rust_places

YOUNG = timedelta(days=1)
# What a lock file calls the one registry whose list is read here. Another one, or a repository, can
# have a crate with the same name and version.
CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index"


def packages_too_young(root: Path, now: datetime | None = None) -> list[str]:
    """What is wrong with the packages of every lock file. One without a time counts too: nobody can
    say that it is old enough."""
    today = now or datetime.now(UTC)
    problems = []
    for lock, name, came_out in [*crates(root), *python_packages(root)]:
        place = lock.relative_to(root).as_posix()
        if came_out is None:
            problems.append(f"{place}: nobody knows when {name} came out")
        elif today - came_out < YOUNG:
            problems.append(f"{place}: {name} came out less than a day ago")
    return problems


def crates(root: Path) -> Iterator[tuple[Path, str, datetime | None]]:
    for place in rust_places(root):
        lock = place.manifest.with_name("Cargo.lock")
        for one in tomllib.loads(lock.read_text(encoding="utf-8")).get("package", []):
            if "source" in one:
                name, version = one["name"], one["version"]
                is_known = one["source"] == CRATES_IO
                came_out = time_of_crate(name, version) if is_known else None
                yield lock, f"{name}@{version}", came_out


def python_packages(root: Path) -> Iterator[tuple[Path, str, datetime | None]]:
    lock = root / "uv.lock"
    if not lock.is_file():
        return
    for one in tomllib.loads(lock.read_text(encoding="utf-8")).get("package", []):
        if not {"virtual", "editable", "directory"} & one["source"].keys():
            files = [*one.get("wheels", []), *([one["sdist"]] if "sdist" in one else [])]
            times = [file.get("upload-time") for file in files]
            # A file can be added to an old version, so the newest one counts.
            known = [datetime.fromisoformat(time) for time in times if time is not None]
            newest = max(known) if known and len(known) == len(files) else None
            yield lock, f"{one['name']}@{one['version']}", newest


def time_of_crate(name: str, version: str) -> datetime | None:
    """When this version came out, as the registry tells it."""
    for index in sorted(cargo_home().glob("registry/index/index.crates.io-*/.cache")):
        file = index / folder_of(name.lower()) / name.lower()
        if not file.is_file():
            continue
        # A head, then each version: its number, a zero, its line as JSON, a zero.
        for part in file.read_bytes().split(b"\0"):
            line = json.loads(part) if part.startswith(b"{") else {}
            if line.get("vers") == version and line.get("pubtime"):
                return datetime.fromisoformat(line["pubtime"])
    return None


def cargo_home() -> Path:
    return Path(os.environ.get("CARGO_HOME") or Path.home() / ".cargo")


def folder_of(name: str) -> str:
    """Where the list of a registry has a crate."""
    if len(name) <= 2:
        return str(len(name))
    return f"3/{name[0]}" if len(name) == 3 else f"{name[:2]}/{name[2:4]}"
