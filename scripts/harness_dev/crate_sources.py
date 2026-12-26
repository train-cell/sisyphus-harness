"""The sources of other people that cargo builds are those that the lock files name (plan §6.1).

Cargo compares a crate with its digest when it comes over the network, and never again. Then it lies
in a folder that all work folders share, and a test has all rights. One changed file there would be
built into every kernel after it, also into an empty build folder."""

from __future__ import annotations

import hashlib
import io
import tarfile
import tomllib
from pathlib import Path

from harness_dev.package_ages import cargo_home
from harness_dev.rust_places import rust_places

# Cargo writes it into the folder when it has unpacked the crate.
UNPACKED = ".cargo-ok"


def changed_crates(root: Path) -> list[str]:
    home = cargo_home()
    settings = [home / name for name in ("config.toml", "config")]
    problems = [f"cargo takes settings from {one}" for one in settings if one.is_file()]
    seen = set()
    for place in rust_places(root):
        lock = place.manifest.with_name("Cargo.lock")
        for one in tomllib.loads(lock.read_text(encoding="utf-8")).get("package", []):
            crate = f"{one['name']}-{one['version']}", one.get("checksum")
            if crate[1] is None or crate in seen:
                continue
            seen.add(crate)
            if wrong := what_is_changed(home / "registry", *crate):
                by = lock.relative_to(root).as_posix()
                problems.append(f"{crate[0]} is not the crate that {by} names: {wrong}")
    return problems


def what_is_changed(registry: Path, name: str, checksum: str) -> str | None:
    """The first file that is not the one of the crate, or nothing."""
    for source in [one.name for one in registry.glob("cache/index.crates.io-*")] or [""]:
        archive = registry / "cache" / source / f"{name}.crate"
        content = archive.read_bytes() if archive.is_file() else b""
        if hashlib.sha256(content).hexdigest() != checksum:
            return "its archive"
        folder = registry / "src" / source
        if not (folder / name).is_dir():
            continue
        # Two names of an archive can be one file on a Mac, so each is opened and not looked up.
        files = [one for one in (folder / name).rglob("*") if one.is_symlink() or not one.is_dir()]
        more = {one.relative_to(folder).as_posix() for one in files} - {f"{name}/{UNPACKED}"}
        with tarfile.open(fileobj=io.BytesIO(content)) as packed:
            for one in packed:
                more.discard(one.name)
                data, file = packed.extractfile(one), folder / one.name
                if data and (not is_real(file) or file.read_bytes() != data.read()):
                    return file.relative_to(folder / name).as_posix()
        if more:
            return min(more).partition("/")[2]
    return None


def is_real(file: Path) -> bool:
    return file.is_file() and not file.is_symlink()
