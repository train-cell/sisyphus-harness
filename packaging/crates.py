"""The Rust crates that the two programs of the release link, for the target of the release, with
the texts of their licence files (plan section 16.6, notices of the archive).

The list comes from `cargo tree` (normal dependencies, the locked and offline graph, the target of
the release), and the folders of the crates from `cargo metadata`. Nothing is fetched.
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

from contents import Refused, manifest

PROGRAMS = ("harness-kernel", "harness-codeidx")


@dataclass(frozen=True)
class Crate:
    name: str
    version: str
    licence: str
    texts: tuple[tuple[str, str], ...]
    # A crate of this checkout, and no library of somebody else.
    is_own: bool


def _texts(folder: Path) -> tuple[tuple[str, str], ...]:
    names = ("LICENSE", "LICENCE", "COPYING", "NOTICE")
    found = sorted(
        path for path in folder.iterdir() if path.is_file() and path.name.upper().startswith(names)
    )
    return tuple((path.name, path.read_text(encoding="utf-8", errors="replace")) for path in found)


def linked(root: Path, programs: tuple[str, ...] = PROGRAMS, inside: str = ".") -> list[Crate]:
    """Every crate that these programs link for the release target, sorted by name. `inside` is the
    folder of their Cargo workspace."""
    target = manifest()["release"]["rust_target"]
    command = [
        "cargo",
        "tree",
        "-e",
        "normal",
        "--offline",
        "--locked",
        "--target",
        target,
        "--prefix",
        "none",
        "--format",
        "{p}|{l}",
    ]
    for program in programs:
        command += ["-p", program]
    tree = subprocess.run(command, cwd=root / inside, capture_output=True, text=True, check=False)
    if tree.returncode != 0:
        raise Refused("ERR_CARGO", f"cargo tree failed: {tree.stderr.strip()[-200:]}")
    metadata = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--locked", "--offline"],
        cwd=root / inside,
        capture_output=True,
        text=True,
        check=False,
    )
    if metadata.returncode != 0:
        raise Refused("ERR_CARGO", f"cargo metadata failed: {metadata.stderr.strip()[-200:]}")
    packages = json.loads(metadata.stdout)["packages"]
    folders = {(one["name"], one["version"]): Path(one["manifest_path"]).parent for one in packages}
    from_here = {(one["name"], one["version"]) for one in packages if one["source"] is None}
    found: dict[tuple[str, str], Crate] = {}
    for line in tree.stdout.splitlines():
        spec, _, licence = line.partition("|")
        parts = spec.split()
        if len(parts) < 2 or not parts[1].startswith("v"):
            continue
        key = (parts[0], parts[1][1:])
        if key in found:
            continue
        folder = folders.get(key)
        if folder is None:
            raise Refused("ERR_CARGO", f"{key[0]} {key[1]} has no folder in the metadata")
        is_own = key in from_here
        texts = () if is_own else _texts(folder)
        found[key] = Crate(key[0], key[1], licence.strip() or "NOASSERTION", texts, is_own)
    return sorted(found.values(), key=lambda crate: (crate.name, crate.version))
